// SelfCompute — the ComputePort an in-VM idle-watcher uses against the VM it is itself running on
// (ADR 0010 D1). The agent reuses the very same domain (WatchEngine/reduce) as palworld-local, so it
// needs a ComputePort; but the VM and its game container already exist (an external `kindle` created
// them), and the only lifecycle action a live VM may safely take on itself is to STOP.
//
// So this wraps a real GceCompute bound to this instance and specializes it:
//   - provision / powerOn are no-ops — there is nothing to create or boot; the agent merely "adopts"
//     its already-running self (provision hands back the self handle so the engine's kindle path runs
//     unchanged: Dark -> Kindling -> Lit, then watch and rest).
//   - getState / powerOff delegate — the watcher observes the instance and, on idle, stops it.
//   - destroy / exportState / importState REJECT — a running VM must never delete or hibernate itself
//     (ADR 0010 D2/D4); hibernate is always external, on an already-stopped server.

import type { ComputeHandle, ComputePort, ComputeSpec, ComputeState, StateBlob } from '@bonfire/core';

export class SelfCompute implements ComputePort {
  constructor(
    private readonly delegate: ComputePort,
    private readonly self: ComputeHandle,
  ) {}

  provision(_spec: ComputeSpec): Promise<ComputeHandle> {
    return Promise.resolve(this.self); // the VM already exists; "provisioning self" is just identity
  }

  powerOn(_handle: ComputeHandle): Promise<void> {
    return Promise.resolve(); // the game container is already running (startup script)
  }

  powerOff(handle: ComputeHandle, opts?: { forced?: boolean }): Promise<void> {
    return this.delegate.powerOff(handle, opts); // instances.stop on self -> the clean rest
  }

  getState(handle: ComputeHandle): Promise<ComputeState> {
    return this.delegate.getState(handle);
  }

  destroy(_handle: ComputeHandle): Promise<void> {
    return Promise.reject(new Error('SelfCompute: a VM must not destroy itself (hibernate is external; ADR 0010 D2/D4)'));
  }

  exportState(_handle: ComputeHandle): Promise<StateBlob> {
    return Promise.reject(new Error('SelfCompute: a VM must not export its own state (hibernate is external; ADR 0010 D2)'));
  }

  importState(_handle: ComputeHandle, _data: StateBlob): Promise<void> {
    return Promise.reject(new Error('SelfCompute: a VM must not import state into itself (wake is external; ADR 0010 D2)'));
  }
}
