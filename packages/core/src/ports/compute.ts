// ComputePort — provisions and powers the infrastructure that runs the game server.
// First impl: DockerCompute (dockerode). Future: GceCompute, FlyCompute.
// Source of truth for the signatures: docs/01-architecture.md.

import type { StateBlob } from './archive.js';

export interface PortMapping {
  readonly port: number; // port the workload listens on
  readonly protocol: 'tcp' | 'udp';
  readonly hostPort?: number; // host port to publish to (defaults to `port`)
}

export interface VolumeMount {
  readonly name: string; // named volume (NOT a bind-mount) for durable saves
  readonly mountPath: string; // mount point inside the workload
}

// Generic description of the workload to provision. Built at the composition root (validated there
// with zod) and handed to the adapter; each adapter maps it to its own primitives and may ignore
// fields it does not need (e.g. a VM adapter reads `image` as a machine image). `core` never
// constructs it — it only carries the type so the port contract is self-contained.
export interface ComputeSpec {
  readonly name: string; // logical workload name (e.g. 'palworld')
  readonly image: string; // image / artifact reference
  readonly platform?: string; // e.g. 'linux/amd64' when the host arch differs
  readonly env: Readonly<Record<string, string>>;
  readonly ports: readonly PortMapping[];
  readonly volumes: readonly VolumeMount[];
}

// Opaque, adapter-owned reference to a provisioned resource (container id/name, VM name…).
// The shell persists it between iterations; only the adapter interprets its contents.
export interface ComputeHandle {
  readonly id: string;
}

export type ComputeState =
  | { tag: 'Absent' }
  | { tag: 'Stopped' }
  | { tag: 'Starting' }
  | { tag: 'Running'; health: 'starting' | 'healthy' | 'unhealthy' }
  | { tag: 'Failed'; reason: string };

export interface ComputePort {
  provision(spec: ComputeSpec): Promise<ComputeHandle>;
  powerOn(handle: ComputeHandle): Promise<void>;
  // `forced` (after a domain timeout) => kill immediately; otherwise a graceful stop.
  // Idempotent: stopping an already-stopped resource is a no-op (hibernate relies on this).
  powerOff(handle: ComputeHandle, opts?: { forced?: boolean }): Promise<void>;
  getState(handle: ComputeHandle): Promise<ComputeState>;
  // --- decoupled persistence (ADR 0006) ---
  // Delete the resource AND its disk (true near-zero idle cost). Used by hibernate and by a dev teardown.
  destroy(handle: ComputeHandle): Promise<void>;
  // Read the durable state (the save) out as a portable blob, for archiving. The resource should be
  // stopped first (no concurrent writes) — see the hibernate use-case.
  exportState(handle: ComputeHandle): Promise<StateBlob>;
  // Restore a previously-exported blob onto the resource's disk, before powerOn (see wake).
  importState(handle: ComputeHandle, data: StateBlob): Promise<void>;
}
