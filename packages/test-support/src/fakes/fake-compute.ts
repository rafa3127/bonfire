// FakeCompute — in-memory ComputePort. Models the lifecycle Absent -> Stopped (provision) ->
// Running (powerOn) -> Stopped (powerOff). Records every call so tests can assert orchestration.

import type { ComputeHandle, ComputePort, ComputeSpec, ComputeState } from '@bonfire/core';

export interface FakeComputeOptions {
  health?: 'starting' | 'healthy' | 'unhealthy'; // health reported once Running (default 'healthy')
}

export class FakeCompute implements ComputePort {
  private readonly resources = new Map<string, ComputeState>();
  private seq = 0;
  private readonly health: 'starting' | 'healthy' | 'unhealthy';

  readonly calls: {
    provision: ComputeSpec[];
    powerOn: string[];
    powerOff: Array<{ id: string; forced: boolean }>;
    getState: string[];
  } = { provision: [], powerOn: [], powerOff: [], getState: [] };

  constructor(opts: FakeComputeOptions = {}) {
    this.health = opts.health ?? 'healthy';
  }

  async provision(spec: ComputeSpec): Promise<ComputeHandle> {
    this.calls.provision.push(spec);
    this.seq += 1;
    const id = `fake-${this.seq}`;
    this.resources.set(id, { tag: 'Stopped' });
    return { id };
  }

  async powerOn(handle: ComputeHandle): Promise<void> {
    this.calls.powerOn.push(handle.id);
    this.ensureKnown(handle.id, 'powerOn');
    this.resources.set(handle.id, { tag: 'Running', health: this.health });
  }

  async powerOff(handle: ComputeHandle, opts?: { forced?: boolean }): Promise<void> {
    this.calls.powerOff.push({ id: handle.id, forced: opts?.forced ?? false });
    this.ensureKnown(handle.id, 'powerOff');
    this.resources.set(handle.id, { tag: 'Stopped' });
  }

  async getState(handle: ComputeHandle): Promise<ComputeState> {
    this.calls.getState.push(handle.id);
    return this.resources.get(handle.id) ?? { tag: 'Absent' };
  }

  private ensureKnown(id: string, op: string): void {
    if (!this.resources.has(id)) {
      throw new Error(`FakeCompute: ${op} on unknown handle '${id}' (provision first)`);
    }
  }
}
