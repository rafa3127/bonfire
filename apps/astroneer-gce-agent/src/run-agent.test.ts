import { describe, expect, it } from 'vitest';
import type { ComputeHandle, ComputePort, ComputeSpec, ComputeState, SessionConfig, StateBlob } from '@bonfire/core';
import type { HeartbeatPublisher } from '@bonfire/heartbeat';
import { FakeComms, FakeGameServer, FakeHeartbeat } from '@bonfire/test-support';
import { SelfCompute } from '@bonfire/compute-gce';
import { type Pollable, WatchEngine } from '@bonfire/runtime';
import { HeartbeatPublishingPoll, isWatching, runAgent } from './run-agent.js';

const SELF: ComputeHandle = { id: 'astroneer' };
const spec: ComputeSpec = { name: 'astroneer', image: 'in-vm-self', env: {}, ports: [], volumes: [] };
const cfg: SessionConfig = {
  emberGraceMs: 300_000,
  kindleTimeoutMs: 120_000,
  dousingTimeoutMs: 60_000,
  unreachableGraceMs: 90_000,
  defaultGraceSeconds: 30,
};

// A delegate that behaves like a real GceCompute bound to a running instance: getState reports Running,
// powerOff (instances.stop on self) is recorded. provision/powerOn are never reached (SelfCompute
// short-circuits them).
class RunningInstance implements ComputePort {
  readonly calls: { powerOff: Array<{ id: string; forced?: boolean }> } = { powerOff: [] };
  provision(): Promise<ComputeHandle> {
    return Promise.reject(new Error('unexpected provision'));
  }
  powerOn(): Promise<void> {
    return Promise.reject(new Error('unexpected powerOn'));
  }
  powerOff(handle: ComputeHandle, opts?: { forced?: boolean }): Promise<void> {
    this.calls.powerOff.push({ id: handle.id, forced: opts?.forced });
    return Promise.resolve();
  }
  getState(_handle: ComputeHandle): Promise<ComputeState> {
    return Promise.resolve({ tag: 'Running', health: 'healthy', address: '1.2.3.4:8777' });
  }
  destroy(): Promise<void> {
    return Promise.reject(new Error('unexpected destroy'));
  }
  exportState(): Promise<StateBlob> {
    return Promise.reject(new Error('unexpected exportState'));
  }
  importState(): Promise<void> {
    return Promise.reject(new Error('unexpected importState'));
  }
}

describe('isWatching', () => {
  it('is true only for the live session states', () => {
    expect(['Kindling', 'Lit', 'Embers'].map((t) => isWatching(t as never))).toEqual([true, true, true]);
    expect(['Dark', 'Dousing'].map((t) => isWatching(t as never))).toEqual([false, false]);
  });
});

describe('runAgent', () => {
  it('adopts the running self, watches an idling server, then saves and stops its own VM', async () => {
    const delegate = new RunningInstance();
    const compute = new SelfCompute(delegate, SELF);
    const game = new FakeGameServer(); // default: Online, 0 players -> idle
    const comms = new FakeComms();
    const engine = new WatchEngine({ compute, game, comms }, cfg, spec);

    // Advance the injected clock by a full ember grace each call (Kindle + every poll), so the idle
    // countdown elapses within a few polls without real waiting. Order in observe (PlayersObserved
    // before Tick) means the kindle-timeout Tick lands on Lit, never on Kindling.
    const t0 = new Date('2026-07-16T00:00:00.000Z');
    let tick = 0;
    const now = (): Date => new Date(t0.getTime() + tick++ * cfg.emberGraceMs);

    await runAgent(engine, compute, SELF, { pollIntervalMs: 1_000, now, sleep: async () => {} });

    // The domain decided to rest: it saved the world (clean shutdown grace)...
    expect(engine.currentState.tag).toBe('Dousing');
    expect(game.calls.saveAndShutdown).toEqual([{ graceSeconds: cfg.defaultGraceSeconds }]);
    // ...and the agent stopped exactly its own instance, once.
    expect(delegate.calls.powerOff).toEqual([{ id: 'astroneer', forced: undefined }]);
  });

  it('never provisions or powers on (it adopts an already-running VM)', async () => {
    const delegate = new RunningInstance();
    const compute = new SelfCompute(delegate, SELF);
    const engine = new WatchEngine({ compute, game: new FakeGameServer(), comms: new FakeComms() }, cfg, spec);

    const t0 = new Date('2026-07-16T00:00:00.000Z');
    let tick = 0;
    const now = (): Date => new Date(t0.getTime() + tick++ * cfg.emberGraceMs);

    // If runAgent tried to provision/powerOn the delegate, RunningInstance would reject and fail this.
    await expect(runAgent(engine, compute, SELF, { pollIntervalMs: 1, now, sleep: async () => {} })).resolves.toBeUndefined();
  });
});

describe('HeartbeatPublishingPoll', () => {
  // A Pollable that just records when it was polled, standing in for the WatchEngine.
  class StubPoll implements Pollable {
    readonly polls: Date[] = [];
    async poll(now: Date): Promise<void> {
      this.polls.push(now);
    }
  }

  const NOW = new Date('2026-07-16T12:00:00.000Z');

  it('polls the inner target, then publishes the live roster', async () => {
    const inner = new StubPoll();
    const game = new FakeGameServer();
    game.setPlayers([{ name: 'Ash' }, { name: 'Solaire' }]);
    const hb = new FakeHeartbeat();
    const poll = new HeartbeatPublishingPoll(inner, { publisher: hb, game, serverId: 'astroneer' });

    await poll.poll(NOW);

    expect(inner.polls).toEqual([NOW]); // the domain poll still ran
    const rec = await hb.read('astroneer');
    expect(rec?.heartbeat).toEqual({ online: true, players: [{ name: 'Ash' }, { name: 'Solaire' }] });
  });

  it('publishes offline with no players when the server is unreachable', async () => {
    const game = new FakeGameServer();
    game.setPlayers([{ name: 'Ash' }]);
    game.setReachable(false);
    const hb = new FakeHeartbeat();
    const poll = new HeartbeatPublishingPoll(new StubPoll(), { publisher: hb, game, serverId: 'astroneer' });

    await poll.poll(NOW);

    expect((await hb.read('astroneer'))?.heartbeat).toEqual({ online: false, players: [] });
  });

  it('is best-effort: a publish failure never breaks the poll', async () => {
    const inner = new StubPoll();
    const failing: HeartbeatPublisher = { publish: () => Promise.reject(new Error('gcs down')) };
    const poll = new HeartbeatPublishingPoll(inner, {
      publisher: failing,
      game: new FakeGameServer(),
      serverId: 'astroneer',
    });

    await expect(poll.poll(NOW)).resolves.toBeUndefined();
    expect(inner.polls).toEqual([NOW]); // the watch loop kept going
  });
});
