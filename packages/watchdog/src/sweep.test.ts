import { describe, expect, it } from 'vitest';
import type { ComputeHandle, ComputePort, ComputeState, StateBlob } from '@bonfire/core';
import { FakeArchive, FakeHeartbeat } from '@bonfire/test-support';
import { runSweep, type InstanceLister, type ServerInstance } from './sweep.js';
import type { SweepConfig } from './policy.js';

const CFG: SweepConfig = { hibernateGraceMs: 3_600_000, staleHeartbeatMs: 120_000 };
const NOW = new Date('2026-06-30T12:00:00.000Z');
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);

// Records the compute calls coldStore / force-stop make. powerOff can be made to fail ONLY on a forced
// stop, so a leak's failure can be isolated without breaking a concurrent hibernate (which powers off
// gracefully).
class RecordingCompute implements ComputePort {
  readonly calls: string[] = [];
  // When set, a FORCED powerOff throws this value (Error or otherwise) — graceful stops still succeed,
  // so a leak's failure can be isolated from a concurrent hibernate's powerOff.
  constructor(private readonly forcedStopThrows?: unknown) {}
  async provision(): Promise<ComputeHandle> {
    throw new Error('unexpected provision');
  }
  async powerOn(): Promise<void> {
    throw new Error('unexpected powerOn');
  }
  async powerOff(h: ComputeHandle, opts?: { forced?: boolean }): Promise<void> {
    if (opts?.forced && this.forcedStopThrows !== undefined) throw this.forcedStopThrows;
    this.calls.push(`powerOff:${h.id}:${opts?.forced ? 'forced' : 'graceful'}`);
  }
  async getState(): Promise<ComputeState> {
    return { tag: 'Stopped' };
  }
  async destroy(h: ComputeHandle): Promise<void> {
    this.calls.push(`destroy:${h.id}`);
  }
  async exportState(h: ComputeHandle): Promise<StateBlob> {
    this.calls.push(`exportState:${h.id}`);
    return (async function* () {
      yield new TextEncoder().encode(`world:${h.id}`);
    })();
  }
  async importState(): Promise<void> {
    throw new Error('unexpected importState');
  }
}

const listerOf = (instances: ServerInstance[]): InstanceLister => ({ list: () => Promise.resolve(instances) });

describe('runSweep', () => {
  it('hibernates a VM stopped past the grace (cold-store: powerOff -> export -> archive -> destroy)', async () => {
    const compute = new RecordingCompute();
    const archive = new FakeArchive();
    const lister = listerOf([{ name: 'old', state: 'stopped', stoppedAt: ago(7_200_000) }]);

    const results = await runSweep({ lister, heartbeat: new FakeHeartbeat(), compute, archive }, CFG, NOW);

    expect(results).toEqual([{ name: 'old', decision: expect.objectContaining({ action: 'hibernate' }), acted: true }]);
    expect(compute.calls).toEqual(['powerOff:old:graceful', 'exportState:old', 'destroy:old']);
    expect(await archive.exists('old')).toBe(true); // the world reached cold storage under the server id
  });

  it('force-stops a running VM whose heartbeat has gone stale (a leaked watcher)', async () => {
    const compute = new RecordingCompute();
    const heartbeat = new FakeHeartbeat({ clock: () => ago(600_000) }); // last beat 10 min ago > 2 min stale
    await heartbeat.publish('leak', { online: true, players: [] });
    const lister = listerOf([{ name: 'leak', state: 'running' }]);

    const results = await runSweep({ lister, heartbeat, compute, archive: new FakeArchive() }, CFG, NOW);

    expect(results[0]?.decision.action).toBe('force-stop');
    expect(compute.calls).toEqual(['powerOff:leak:forced']);
  });

  it('leaves a running VM with a fresh heartbeat alone', async () => {
    const compute = new RecordingCompute();
    const heartbeat = new FakeHeartbeat({ clock: () => ago(30_000) }); // 30s ago, well within stale
    await heartbeat.publish('ok', { online: true, players: [{ name: 'Ash' }] });

    const results = await runSweep(
      { lister: listerOf([{ name: 'ok', state: 'running' }]), heartbeat, compute, archive: new FakeArchive() },
      CFG,
      NOW,
    );

    expect(results[0]).toEqual({ name: 'ok', decision: expect.objectContaining({ action: 'none' }), acted: false });
    expect(compute.calls).toEqual([]); // nothing touched
  });

  it('isolates a per-server failure and still sweeps the rest', async () => {
    const compute = new RecordingCompute(new Error('gce stop failed')); // forced stops throw
    const heartbeat = new FakeHeartbeat({ clock: () => ago(600_000) });
    await heartbeat.publish('leak', { online: true, players: [] });
    const lister = listerOf([
      { name: 'leak', state: 'running' }, // -> force-stop, which throws
      { name: 'old', state: 'stopped', stoppedAt: ago(7_200_000) }, // -> hibernate, succeeds
    ]);

    const results = await runSweep({ lister, heartbeat, compute, archive: new FakeArchive() }, CFG, NOW);

    expect(results[0]).toMatchObject({ name: 'leak', acted: false, error: 'gce stop failed' });
    expect(results[1]).toMatchObject({ name: 'old', decision: { action: 'hibernate' }, acted: true });
    expect(compute.calls).toContain('destroy:old'); // the second server was still cold-stored
  });

  it('records a non-Error throw as its string form', async () => {
    const compute = new RecordingCompute('boom'); // a forced stop rejects with a bare string
    const heartbeat = new FakeHeartbeat({ clock: () => ago(600_000) });
    await heartbeat.publish('leak', { online: true, players: [] });

    const results = await runSweep(
      { lister: listerOf([{ name: 'leak', state: 'running' }]), heartbeat, compute, archive: new FakeArchive() },
      CFG,
      NOW,
    );

    expect(results[0]).toMatchObject({ acted: false, error: 'boom' });
  });
});
