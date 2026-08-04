// FakeCompute — in-memory ComputePort. Models the lifecycle Absent -> Stopped (provision) ->
// Running (powerOn) -> Stopped (powerOff). Records every call so tests can assert orchestration.

import type { ComputeHandle, ComputePort, ComputeSpec, ComputeState, StateBlob } from '@bonfire/core';

export interface FakeComputeOptions {
  health?: 'starting' | 'healthy' | 'unhealthy'; // health reported once Running (default 'healthy')
}

export class FakeCompute implements ComputePort {
  private readonly resources = new Map<string, ComputeState>();
  private readonly saves = new Map<string, Uint8Array[]>(); // in-memory durable state per handle
  private readonly addresses = new Map<string, string>(); // reachable address once Running (per handle)
  private readonly byName = new Map<string, string>(); // spec.name -> handle id, so provision can adopt (ADR 0020)
  private seq = 0;
  private readonly health: 'starting' | 'healthy' | 'unhealthy';

  readonly calls: {
    provision: ComputeSpec[];
    powerOn: string[];
    powerOff: Array<{ id: string; forced: boolean }>;
    getState: string[];
    destroy: string[];
    exportState: string[];
    importState: string[];
  } = { provision: [], powerOn: [], powerOff: [], getState: [], destroy: [], exportState: [], importState: [] };

  constructor(opts: FakeComputeOptions = {}) {
    this.health = opts.health ?? 'healthy';
  }

  async provision(spec: ComputeSpec): Promise<ComputeHandle> {
    this.calls.provision.push(spec);
    // Idempotent adopt (ADR 0020): a resource with this name already exists -> return its handle
    // untouched (state and durable save preserved), never a second resource.
    const adopted = this.byName.get(spec.name);
    if (adopted !== undefined) return { id: adopted };
    this.seq += 1;
    const id = `fake-${this.seq}`;
    this.byName.set(spec.name, id);
    this.resources.set(id, { tag: 'Stopped' });
    const port = spec.ports[0];
    if (port !== undefined) this.addresses.set(id, `localhost:${port.hostPort ?? port.port}`);
    return { id };
  }

  async powerOn(handle: ComputeHandle): Promise<void> {
    this.calls.powerOn.push(handle.id);
    this.ensureKnown(handle.id, 'powerOn');
    const address = this.addresses.get(handle.id);
    this.resources.set(
      handle.id,
      address === undefined
        ? { tag: 'Running', health: this.health }
        : { tag: 'Running', health: this.health, address },
    );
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

  async destroy(handle: ComputeHandle): Promise<void> {
    this.calls.destroy.push(handle.id);
    this.resources.delete(handle.id); // -> Absent; disk gone too
    this.saves.delete(handle.id);
    // Free the name so a later provision creates a fresh resource rather than adopting a ghost id
    // (ADR 0020). This is what makes the export -> destroy -> provision -> import round-trip honest.
    for (const [name, id] of this.byName) if (id === handle.id) this.byName.delete(name);
  }

  async exportState(handle: ComputeHandle): Promise<StateBlob> {
    this.calls.exportState.push(handle.id);
    this.ensureKnown(handle.id, 'exportState');
    const chunks = this.saves.get(handle.id) ?? [];
    return (async function* () {
      yield* chunks;
    })();
  }

  async importState(handle: ComputeHandle, data: StateBlob): Promise<void> {
    this.calls.importState.push(handle.id);
    this.ensureKnown(handle.id, 'importState');
    const chunks: Uint8Array[] = [];
    for await (const chunk of data) chunks.push(chunk);
    this.saves.set(handle.id, chunks);
  }

  private ensureKnown(id: string, op: string): void {
    if (!this.resources.has(id)) {
      throw new Error(`FakeCompute: ${op} on unknown handle '${id}' (provision first)`);
    }
  }
}
