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
  constructor(private readonly beat: Heartbeat | null) {}
  read(_id: string): Promise<HeartbeatRecord | null> {
    // publishedAt is irrelevant to the Discord front door (it only reads content); a fixed value keeps
    // these tests deterministic. The watchdog, which DOES care about freshness, is tested separately.
    return Promise.resolve(this.beat === null ? null : { heartbeat: this.beat, publishedAt: new Date(0) });
  }
}

function setup(
  compute: StubCompute,
  extras: { archive?: FakeArchive; game?: FakeGameServer; heartbeat?: HeartbeatReader; hibernateMode?: 'graceful' | 'cold' } = {},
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
  };
  const handler = new CommandHandler(ports, {
    spec: SPEC,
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

  it('falls back to "unknown address" when running without an address', async () => {
    const { handler, replies } = setup(new StubCompute({ tag: 'Running', health: 'healthy' }));
    await handler.handle(gamer('Light'), { authorized: false });
    expect(replies[0]).toBe('🔥 Already lit at `unknown address`.');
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

describe('CommandHandler — status (gamer)', () => {
  it('reports lit with the online count from the heartbeat', async () => {
    const players: PlayerInfo[] = [{ name: 'a' }, { name: 'b' }];
    const heartbeat = new FakeHeartbeat({ online: true, players });
    const { handler, replies } = setup(new StubCompute(RUNNING), { heartbeat });
    await handler.handle(gamer('Status'), { authorized: false });
    expect(replies[0]).toBe('🔥 Lit at `1.2.3.4:8211` — 2 online.');
  });

  it('reports 0 online when no heartbeat has been published', async () => {
    const { handler, replies } = setup(new StubCompute(RUNNING));
    await handler.handle(gamer('Status'), { authorized: false });
    expect(replies[0]).toBe('🔥 Lit at `1.2.3.4:8211` — 0 online.');
  });

  it('reports each non-running state', async () => {
    for (const [state, re] of [
      [{ tag: 'Starting' }, /being lit/],
      [{ tag: 'Stopped' }, /Resting/],
      [{ tag: 'Absent' }, /Dark \(hibernated\)/],
      [{ tag: 'Failed', reason: 'x' }, /Failed: x/],
    ] as const) {
      const { handler, replies } = setup(new StubCompute(state));
      await handler.handle(gamer('Status'), { authorized: false });
      expect(replies[0]).toMatch(re);
    }
  });
});

describe('CommandHandler — who (gamer)', () => {
  it('says dark when there is no heartbeat', async () => {
    const { handler, replies } = setup(new StubCompute(RUNNING));
    await handler.handle(gamer('Who'), { authorized: false });
    expect(replies[0]).toMatch(/dark/);
  });

  it('says dark when the heartbeat is offline', async () => {
    const heartbeat = new FakeHeartbeat({ online: false, players: [] });
    const { handler, replies } = setup(new StubCompute(RUNNING), { heartbeat });
    await handler.handle(gamer('Who'), { authorized: false });
    expect(replies[0]).toMatch(/dark/);
  });

  it('says nobody is online when up but empty', async () => {
    const heartbeat = new FakeHeartbeat({ online: true, players: [] });
    const { handler, replies } = setup(new StubCompute(RUNNING), { heartbeat });
    await handler.handle(gamer('Who'), { authorized: false });
    expect(replies[0]).toBe('Nobody is online right now.');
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
