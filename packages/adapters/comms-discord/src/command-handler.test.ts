import { describe, expect, it } from 'vitest';
import type {
  ComputeHandle,
  ComputeSpec,
  ComputeState,
  PlayerInfo,
  StateBlob,
} from '@bonfire/core';
import { FakeArchive, FakeGameServer } from '@bonfire/test-support';
import { CommandHandler, type CommandHandlerPorts } from './command-handler.js';
import { InMemoryOperationsGate, type OperationsGate } from './operations.js';
import { helpText } from './help.js';
import type { Heartbeat, HeartbeatRecord, HeartbeatReader } from '@bonfire/heartbeat';
import type { CommandIntent, CommandTier } from './parse.js';

const SPEC: ComputeSpec = {
  name: 'palworld',
  image: 'img',
  env: {},
  ports: [{ port: 8211, protocol: 'udp' }],
  volumes: [],
};
const RUNNING: ComputeState = { tag: 'Running', health: 'healthy', address: '1.2.3.4:8211' };

// A state-machine ComputePort stub keyed on nothing (returns its current state regardless of handle),
// so the handler's deterministic `{id: spec.name}` handle just works. Far more controllable than
// FakeCompute for hitting every ComputeState branch (Starting/Failed/no-address). Lives in the test
// file (not gated), so its own branches cost nothing.
class StubCompute {
  state: ComputeState;
  afterPowerOn: ComputeState = RUNNING;
  failWith: unknown = undefined;
  provisions = 0;
  powerOns = 0;
  destroys = 0;
  readonly powerOffCalls: boolean[] = [];

  constructor(initial: ComputeState) {
    this.state = initial;
  }
  provision(_spec: ComputeSpec): Promise<ComputeHandle> {
    this.provisions += 1;
    this.state = { tag: 'Stopped' };
    return Promise.resolve({ id: 'palworld' });
  }
  powerOn(_handle: ComputeHandle): Promise<void> {
    this.powerOns += 1;
    this.state = this.afterPowerOn;
    return Promise.resolve();
  }
  powerOff(_handle: ComputeHandle, opts?: { forced?: boolean }): Promise<void> {
    this.powerOffCalls.push(opts?.forced ?? false);
    this.state = { tag: 'Stopped' };
    return Promise.resolve();
  }
  getState(_handle: ComputeHandle): Promise<ComputeState> {
    if (this.failWith !== undefined) return Promise.reject(this.failWith);
    return Promise.resolve(this.state);
  }
  destroy(_handle: ComputeHandle): Promise<void> {
    this.destroys += 1;
    this.state = { tag: 'Absent' };
    return Promise.resolve();
  }
  exportState(_handle: ComputeHandle): Promise<StateBlob> {
    return Promise.resolve(
      (async function* () {
        yield new Uint8Array([1, 2]);
      })(),
    );
  }
  importState(_handle: ComputeHandle, _data: StateBlob): Promise<void> {
    return Promise.resolve();
  }
}

class FakeHeartbeat implements HeartbeatReader {
  constructor(
    private readonly beat: Heartbeat | null,
    private readonly publishedAt: Date = new Date(0), // fresh relative to the injected epoch clock
  ) {}
  read(_id: string): Promise<HeartbeatRecord | null> {
    return Promise.resolve(this.beat === null ? null : { heartbeat: this.beat, publishedAt: this.publishedAt });
  }
}

function setup(
  compute: StubCompute,
  extras: {
    archive?: FakeArchive;
    game?: FakeGameServer;
    heartbeat?: HeartbeatReader;
    hibernateMode?: 'graceful' | 'cold';
    clock?: () => Date;
    specEnv?: Record<string, string>;
    operations?: OperationsGate;
  } = {},
) {
  const replies: string[] = [];
  const archive = extras.archive ?? new FakeArchive();
  const game = extras.game ?? new FakeGameServer();
  const heartbeat = extras.heartbeat ?? new FakeHeartbeat(null);
  const ports: CommandHandlerPorts = {
    compute,
    archive,
    gameAt: () => game,
    heartbeat,
    reply: (m) => {
      replies.push(m);
      return Promise.resolve();
    },
    // Freshness is age-based; pinning the clock to the fake's default publishedAt makes beats fresh.
    clock: extras.clock ?? (() => new Date(0)),
    ...(extras.operations !== undefined ? { operations: extras.operations } : {}),
  };
  const handler = new CommandHandler(ports, {
    spec: extras.specEnv === undefined ? SPEC : { ...SPEC, env: extras.specEnv },
    archiveId: 'palworld',
    graceSeconds: 30,
    ...(extras.hibernateMode !== undefined ? { hibernateMode: extras.hibernateMode } : {}),
  });
  return { handler, replies, archive, game };
}

function gamer(tag: CommandIntent['tag']) {
  return { intent: { tag } as CommandIntent, tier: 'gamer' as CommandTier };
}
function admin(tag: CommandIntent['tag']) {
  return { intent: { tag } as CommandIntent, tier: 'admin' as CommandTier };
}

describe('CommandHandler — authorization', () => {
  it('rejects an admin command from an unauthorized member without acting', async () => {
    const compute = new StubCompute(RUNNING);
    const { handler, replies } = setup(compute);
    await handler.handle(admin('Destroy'), { authorized: false });
    expect(replies).toEqual(['⛔ That is an admin command.']);
    expect(compute.destroys).toBe(0);
  });

  it('allows an admin command from an authorized member', async () => {
    const compute = new StubCompute(RUNNING);
    const { handler, replies } = setup(compute);
    await handler.handle(admin('Destroy'), { authorized: true });
    expect(compute.destroys).toBe(1);
    expect(replies[0]).toMatch(/Destroyed/);
  });
});

describe('CommandHandler — help', () => {
  it('replies the gamer help to /bonfire help without touching any port', async () => {
    const compute = new StubCompute(RUNNING);
    const { handler, replies } = setup(compute);
    await handler.handle(gamer('Help'), { authorized: false });
    expect(replies[0]).toBe(helpText('gamer'));
    expect(compute.powerOns + compute.destroys + compute.provisions).toBe(0);
  });

  it('replies the admin help to an authorized /bonfire-admin help', async () => {
    const { handler, replies } = setup(new StubCompute(RUNNING));
    await handler.handle(admin('Help'), { authorized: true });
    expect(replies[0]).toBe(helpText('admin'));
  });

  it('gates the admin help like any other admin command', async () => {
    const { handler, replies } = setup(new StubCompute(RUNNING));
    await handler.handle(admin('Help'), { authorized: false });
    expect(replies).toEqual(['⛔ That is an admin command.']);
  });
});

describe('CommandHandler — light (gamer)', () => {
  it('reports already-lit when running', async () => {
    const { handler, replies } = setup(new StubCompute(RUNNING));
    await handler.handle(gamer('Light'), { authorized: false });
    expect(replies[0]).toBe('🔥 Already lit at `1.2.3.4:8211`.');
  });

  it('reports a transition (never "unknown address") when running without an address', async () => {
    const { handler, replies } = setup(new StubCompute({ tag: 'Running', health: 'healthy' }));
    await handler.handle(gamer('Light'), { authorized: false });
    expect(replies[0]).toBe('🔥 Already lit — the VM is in transition, its address will follow shortly.');
  });

  it('says it is already being lit when starting', async () => {
    const { handler, replies } = setup(new StubCompute({ tag: 'Starting' }));
    await handler.handle(gamer('Light'), { authorized: false });
    expect(replies[0]).toMatch(/already being lit/);
  });

  it('powers on a rested server and announces the address', async () => {
    const compute = new StubCompute({ tag: 'Stopped' });
    const { handler, replies } = setup(compute);
    await handler.handle(gamer('Light'), { authorized: false });
    expect(compute.powerOns).toBe(1);
    expect(replies[0]).toBe('🔥 Kindling — the server is coming up at `1.2.3.4:8211`. It takes a few minutes to become joinable.');
  });

  it('wakes a hibernated server from the archive and announces it', async () => {
    const archive = new FakeArchive();
    await archive.save('palworld', (async function* () {
      yield new Uint8Array([9]);
    })());
    const compute = new StubCompute({ tag: 'Absent' });
    const { handler, replies } = setup(compute, { archive });
    await handler.handle(gamer('Light'), { authorized: false });
    expect(compute.provisions).toBe(1);
    expect(archive.calls.load).toContain('palworld');
    expect(replies[0]).toMatch(/coming up at `1\.2\.3\.4:8211`/);
  });

  it('refuses to light when absent AND no world is archived — clear message, NOTHING provisioned', async () => {
    const compute = new StubCompute({ tag: 'Absent' });
    const { handler, replies, archive } = setup(compute); // empty FakeArchive: no world exists
    await handler.handle(gamer('Light'), { authorized: false });
    expect(compute.provisions).toBe(0); // a failed light must never leave compute behind
    expect(archive.calls.load).toHaveLength(0);
    expect(replies[0]).toBe(
      '🌑 There is no saved world for `palworld` — nothing to relight. An admin can start a fresh one with `/bonfire-admin kindle`.',
    );
  });

  it('announces ignition without an address when the server is not running yet', async () => {
    const compute = new StubCompute({ tag: 'Stopped' });
    compute.afterPowerOn = { tag: 'Starting' };
    const { handler, replies } = setup(compute);
    await handler.handle(gamer('Light'), { authorized: false });
    expect(replies[0]).toBe('🔥 Kindling — the server is coming up. It takes a few minutes to become joinable.');
  });

  it('surfaces a failed state', async () => {
    const { handler, replies } = setup(new StubCompute({ tag: 'Failed', reason: 'oom' }));
    await handler.handle(gamer('Light'), { authorized: false });
    expect(replies[0]).toMatch(/failed state: oom/);
  });
});

describe('CommandHandler — status (gamer): the VM and the game are reported as separate layers', () => {
  it('joinable: running VM + fresh heartbeat online, with the player count and the Xbox hint', async () => {
    const players: PlayerInfo[] = [{ name: 'a' }, { name: 'b' }];
    const heartbeat = new FakeHeartbeat({ online: true, players });
    const { handler, replies } = setup(new StubCompute(RUNNING), {
      heartbeat,
      specEnv: { SERVER_NAME: 'Bonfire Palworld' },
    });
    await handler.handle(gamer('Status'), { authorized: false });
    expect(replies[0]).toBe(
      '🔥 Lit and joinable at `1.2.3.4:8211` — 2 online. Xbox/Game Pass: community browser → "Bonfire Palworld".',
    );
  });

  it('joinable without a SERVER_NAME omits the hint', async () => {
    const heartbeat = new FakeHeartbeat({ online: true, players: [] });
    const { handler, replies } = setup(new StubCompute(RUNNING), { heartbeat });
    await handler.handle(gamer('Status'), { authorized: false });
    expect(replies[0]).toBe('🔥 Lit and joinable at `1.2.3.4:8211` — 0 online.');
  });

  it('running VM with NO heartbeat ever = installing, explicitly NOT joinable', async () => {
    const { handler, replies } = setup(new StubCompute(RUNNING));
    await handler.handle(gamer('Status'), { authorized: false });
    expect(replies[0]).toBe(
      '🌋 The VM is up at `1.2.3.4:8211`, but no signals from inside yet — a first boot installs the game (~15 min). Not joinable yet.',
    );
  });

  it('running VM with a fresh-but-offline heartbeat = game booting, NOT joinable', async () => {
    const heartbeat = new FakeHeartbeat({ online: false, players: [] });
    const { handler, replies } = setup(new StubCompute(RUNNING), { heartbeat });
    await handler.handle(gamer('Status'), { authorized: false });
    expect(replies[0]).toBe('🌋 The VM is up at `1.2.3.4:8211`, but the game inside is still booting — not joinable yet.');
  });

  it('running VM with a STALE heartbeat says so, with the age', async () => {
    const heartbeat = new FakeHeartbeat({ online: true, players: [] }, new Date(0));
    const tenMinutesLater = () => new Date(10 * 60_000);
    const { handler, replies } = setup(new StubCompute(RUNNING), { heartbeat, clock: tenMinutesLater });
    await handler.handle(gamer('Status'), { authorized: false });
    expect(replies[0]).toBe(
      '⚠️ The VM is up at `1.2.3.4:8211`, but the in-VM watcher went quiet ~10 min ago — the game may be restarting. Check again shortly.',
    );
  });

  it('reports each non-running state honestly', async () => {
    for (const [state, re] of [
      [{ tag: 'Starting' }, /VM is starting — the game is not up yet/],
      [{ tag: 'Stopped' }, /Resting \(VM off; the world is on its disk\)/],
      [{ tag: 'Absent' }, /Dark \(no VM/],
      [{ tag: 'Failed', reason: 'x' }, /Failed: x/],
    ] as const) {
      const { handler, replies } = setup(new StubCompute(state));
      await handler.handle(gamer('Status'), { authorized: false });
      expect(replies[0]).toMatch(re);
    }
  });
});

describe('CommandHandler — who (gamer): never says "dark" about a running VM', () => {
  it('distinguishes resting, dark and starting', async () => {
    for (const [state, re] of [
      [{ tag: 'Stopped' }, /resting — nobody is around/],
      [{ tag: 'Absent' }, /dark — nobody is around/],
      [{ tag: 'Starting' }, /not up yet — nobody is around/],
      [{ tag: 'Failed', reason: 'x' }, /not up yet — nobody is around/],
    ] as const) {
      const { handler, replies } = setup(new StubCompute(state));
      await handler.handle(gamer('Who'), { authorized: false });
      expect(replies[0]).toMatch(re);
    }
  });

  it('running + no heartbeat ever = likely installing (NOT "dark")', async () => {
    const { handler, replies } = setup(new StubCompute(RUNNING));
    await handler.handle(gamer('Who'), { authorized: false });
    expect(replies[0]).toBe('🌋 No signals from inside yet — the game is likely still installing (first boot).');
  });

  it('running + stale heartbeat says the watcher went quiet, with the age', async () => {
    const heartbeat = new FakeHeartbeat({ online: true, players: [] }, new Date(0));
    const { handler, replies } = setup(new StubCompute(RUNNING), { heartbeat, clock: () => new Date(4 * 60_000) });
    await handler.handle(gamer('Who'), { authorized: false });
    expect(replies[0]).toBe('⚠️ The in-VM watcher went quiet ~4 min ago — the game may be restarting.');
  });

  it('running + fresh-but-offline heartbeat = booting (NOT "dark")', async () => {
    const heartbeat = new FakeHeartbeat({ online: false, players: [] });
    const { handler, replies } = setup(new StubCompute(RUNNING), { heartbeat });
    await handler.handle(gamer('Who'), { authorized: false });
    expect(replies[0]).toBe('🌋 The game is still booting — not joinable yet.');
  });

  it('says nobody is online when up but empty — and that it IS joinable', async () => {
    const heartbeat = new FakeHeartbeat({ online: true, players: [] });
    const { handler, replies } = setup(new StubCompute(RUNNING), { heartbeat });
    await handler.handle(gamer('Who'), { authorized: false });
    expect(replies[0]).toBe('Nobody is online right now — the game is up and joinable.');
  });

  it('lists the online players', async () => {
    const heartbeat = new FakeHeartbeat({ online: true, players: [{ name: 'Ash' }, { name: 'Solaire' }] });
    const { handler, replies } = setup(new StubCompute(RUNNING), { heartbeat });
    await handler.handle(gamer('Who'), { authorized: false });
    expect(replies[0]).toBe('🎮 Online: Ash, Solaire');
  });
});

describe('CommandHandler — admin lifecycle', () => {
  it('kindle provisions, powers on and announces', async () => {
    const compute = new StubCompute({ tag: 'Absent' });
    const { handler, replies } = setup(compute);
    await handler.handle(admin('Kindle'), { authorized: true });
    expect(compute.provisions).toBe(1);
    expect(compute.powerOns).toBe(1);
    expect(replies[0]).toMatch(/coming up at `1\.2\.3\.4:8211`/);
  });

  it('wake restores from the archive and announces', async () => {
    const archive = new FakeArchive();
    await archive.save('palworld', (async function* () {
      yield new Uint8Array([7]);
    })());
    const compute = new StubCompute({ tag: 'Absent' });
    const { handler, replies } = setup(compute, { archive });
    await handler.handle(admin('Wake'), { authorized: true });
    expect(archive.calls.load).toContain('palworld');
    expect(replies[0]).toMatch(/coming up at/);
  });

  it('rest force-powers-off', async () => {
    const compute = new StubCompute(RUNNING);
    const { handler, replies } = setup(compute);
    await handler.handle(admin('Rest'), { authorized: true });
    expect(compute.powerOffCalls).toEqual([true]);
    expect(replies[0]).toMatch(/Forced the bonfire to rest/);
  });

  it('hibernate saves, archives and destroys when running', async () => {
    const compute = new StubCompute(RUNNING);
    const { handler, replies, archive, game } = setup(compute);
    await handler.handle(admin('Hibernate'), { authorized: true });
    expect(game.calls.saveAndShutdown).toHaveLength(1);
    expect(archive.calls.save).toContain('palworld');
    expect(compute.destroys).toBe(1);
    expect(replies[0]).toMatch(/Hibernated to `palworld`/);
  });

  it('hibernate handles an address without a port', async () => {
    const compute = new StubCompute({ tag: 'Running', health: 'healthy', address: 'myhost' });
    const { handler, replies, game } = setup(compute);
    await handler.handle(admin('Hibernate'), { authorized: true });
    expect(game.calls.saveAndShutdown).toHaveLength(1);
    expect(replies[0]).toMatch(/Hibernated/);
  });

  it('refuses to hibernate a server that is not lit', async () => {
    const compute = new StubCompute({ tag: 'Stopped' });
    const { handler, replies, game } = setup(compute);
    await handler.handle(admin('Hibernate'), { authorized: true });
    expect(game.calls.saveAndShutdown).toHaveLength(0);
    expect(replies[0]).toMatch(/must be lit/);
  });

  it('cold hibernate archives WITHOUT a game save and reports it honestly (ADR 0014 D4)', async () => {
    const compute = new StubCompute(RUNNING);
    const { handler, replies, archive, game } = setup(compute, { hibernateMode: 'cold' });
    await handler.handle(admin('Hibernate'), { authorized: true });
    expect(game.calls.saveAndShutdown).toHaveLength(0); // no external graceful save exists in the cloud
    expect(compute.powerOffCalls).toEqual([false]); // coldStore's defensive, idempotent power-off
    expect(archive.calls.save).toContain('palworld');
    expect(compute.destroys).toBe(1);
    expect(replies[0]).toMatch(/cold: powered off trusting the autosave/);
  });

  it('cold hibernate also takes an already-rested (Stopped) server', async () => {
    const compute = new StubCompute({ tag: 'Stopped' });
    const { handler, replies, archive } = setup(compute, { hibernateMode: 'cold' });
    await handler.handle(admin('Hibernate'), { authorized: true });
    expect(archive.calls.save).toContain('palworld');
    expect(compute.destroys).toBe(1);
    expect(replies[0]).toMatch(/Hibernated to `palworld`/);
  });

  it('cold hibernate on an absent server is a friendly no-op', async () => {
    const compute = new StubCompute({ tag: 'Absent' });
    const { handler, replies, archive } = setup(compute, { hibernateMode: 'cold' });
    await handler.handle(admin('Hibernate'), { authorized: true });
    expect(archive.calls.save).toHaveLength(0);
    expect(compute.destroys).toBe(0);
    expect(replies[0]).toMatch(/Already dark/);
  });

  it('cold mode surfaces the cold wording in the admin help', async () => {
    const { handler, replies } = setup(new StubCompute(RUNNING), { hibernateMode: 'cold' });
    await handler.handle(admin('Help'), { authorized: true });
    expect(replies[0]).toBe(helpText('admin', { coldHibernate: true }));
    expect(replies[0]).toMatch(/trusting the game autosave/);
  });

  it('destroy deletes the compute', async () => {
    const compute = new StubCompute(RUNNING);
    const { handler, replies } = setup(compute);
    await handler.handle(admin('Destroy'), { authorized: true });
    expect(compute.destroys).toBe(1);
    expect(replies[0]).toMatch(/Destroyed/);
  });
});

describe('CommandHandler — error handling', () => {
  it('replies with the Error message when a use-case throws', async () => {
    const compute = new StubCompute(RUNNING);
    compute.failWith = new Error('boom');
    const { handler, replies } = setup(compute);
    await handler.handle(gamer('Light'), { authorized: false });
    expect(replies[0]).toBe('⚠️ `Light` failed: boom');
  });

  it('stringifies a non-Error throw', async () => {
    const compute = new StubCompute(RUNNING);
    compute.failWith = 'kaboom';
    const { handler, replies } = setup(compute);
    await handler.handle(gamer('Status'), { authorized: false });
    expect(replies[0]).toBe('⚠️ `Status` failed: kaboom');
  });
});

// Source of truth: ADR 0016 D1/D2 — during a wake/hibernate the compute snapshot misleads (a
// mid-import VM reads Stopped: the old status said "Resting: light to relight", advice that powers
// the VM on WITHOUT its data disk), so the gate answers first and light is race-proof.
describe('CommandHandler — in-flight operations gate (ADR 0016)', () => {
  function gateAt(kind: 'wake' | 'hibernate'): InMemoryOperationsGate {
    const gate = new InMemoryOperationsGate();
    gate.begin(kind, new Date(0));
    return gate;
  }

  it('status during a wake reports Kindling with elapsed minutes, never the raw snapshot', async () => {
    const compute = new StubCompute({ tag: 'Stopped' }); // the misleading mid-import snapshot
    const { handler, replies } = setup(compute, { operations: gateAt('wake'), clock: () => new Date(120_000) });
    await handler.handle(gamer('Status'), { authorized: false });
    expect(replies[0]).toBe(
      '🔥 Kindling — the world is being restored from the archive (~2 min in). The address arrives with the ready announcement.',
    );
  });

  it('status during a hibernate reports Archiving', async () => {
    const { handler, replies } = setup(new StubCompute(RUNNING), {
      operations: gateAt('hibernate'),
      clock: () => new Date(60_000),
    });
    await handler.handle(gamer('Status'), { authorized: false });
    expect(replies[0]).toBe('🌌 Archiving — the world is being exported to cold storage (~1 min in).');
  });

  it('light during a wake answers already-kindling and powers NOTHING on (the mid-import race)', async () => {
    const compute = new StubCompute({ tag: 'Stopped' }); // mid-import: powering on here loses the disk
    const { handler, replies } = setup(compute, { operations: gateAt('wake'), clock: () => new Date(0) });
    const started = await handler.handle(gamer('Light'), { authorized: false });
    expect(compute.powerOns).toBe(0);
    expect(started).toBe(true); // a boot IS in progress — the host's watcher cue stays truthful
    expect(replies[0]).toMatch(/Kindling — the world is being restored/);
  });

  it('light during a hibernate is declined and starts nothing', async () => {
    const compute = new StubCompute({ tag: 'Stopped' });
    const { handler, replies } = setup(compute, { operations: gateAt('hibernate') });
    const started = await handler.handle(gamer('Light'), { authorized: false });
    expect(compute.powerOns).toBe(0);
    expect(started).toBe(false);
    expect(replies[0]).toBe('🌌 The bonfire is being archived right now — try again once it finishes.');
  });

  it('who during a wake says Kindling; during a hibernate says Archiving', async () => {
    const wakeSide = setup(new StubCompute(RUNNING), { operations: gateAt('wake') });
    await wakeSide.handler.handle(gamer('Who'), { authorized: false });
    expect(wakeSide.replies[0]).toBe('🔥 Kindling — the world is still being restored; nobody is around yet.');

    const hibSide = setup(new StubCompute(RUNNING), { operations: gateAt('hibernate') });
    await hibSide.handler.handle(gamer('Who'), { authorized: false });
    expect(hibSide.replies[0]).toBe('🌌 Archiving — the world is being put into cold storage; nobody is around.');
  });

  it('a light-wake brackets the gate: in-flight while the world restores, cleared after', async () => {
    const gate = new InMemoryOperationsGate();
    const archive = new FakeArchive();
    await archive.save('palworld', (async function* () {
      yield new Uint8Array([9]);
    })());
    const compute = new StubCompute({ tag: 'Absent' });
    let seenDuringImport: string | undefined;
    compute.importState = () => {
      seenDuringImport = gate.current()?.kind;
      return Promise.resolve();
    };
    const { handler } = setup(compute, { archive, operations: gate });
    await handler.handle(gamer('Light'), { authorized: false });
    expect(seenDuringImport).toBe('wake'); // visible to concurrent commands mid-saga
    expect(gate.current()).toBeNull(); // and cleared once the saga completes
  });

  it('a FAILED saga clears the gate (finally), so no stale latch survives', async () => {
    const gate = new InMemoryOperationsGate();
    const compute = new StubCompute({ tag: 'Absent' });
    const { handler, replies } = setup(compute, { operations: gate }); // empty archive: wake will throw
    await handler.handle(admin('Wake'), { authorized: true });
    expect(replies[0]).toMatch(/`Wake` failed/);
    expect(gate.current()).toBeNull();
  });

  it('cold hibernate brackets the gate too', async () => {
    const gate = new InMemoryOperationsGate();
    const compute = new StubCompute(RUNNING);
    const { handler } = setup(compute, { hibernateMode: 'cold', operations: gate });
    await handler.handle(admin('Hibernate'), { authorized: true });
    expect(gate.current()).toBeNull();
    expect(compute.destroys).toBe(1);
  });

  it('graceful hibernate brackets the gate too', async () => {
    const gate = new InMemoryOperationsGate();
    const compute = new StubCompute(RUNNING);
    const { handler, archive } = setup(compute, { operations: gate });
    await handler.handle(admin('Hibernate'), { authorized: true });
    expect(gate.current()).toBeNull();
    expect(archive.calls.save).toContain('palworld');
  });

  // D2: transitional compute states are worded as transitions — `unknown address` is gone.
  it('status reports a transition when Running carries no address (no gate involved)', async () => {
    const { handler, replies } = setup(new StubCompute({ tag: 'Running', health: 'unhealthy' }));
    await handler.handle(gamer('Status'), { authorized: false });
    expect(replies[0]).toBe(
      '🌋 The VM is in transition (powering on or off) — no address right now. Check again shortly.',
    );
  });
});
