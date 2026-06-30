// The sweep — one watchdog pass (ADR 0013 D3/D4). Enumerate every Bonfire server, reduce each to a
// ServerObservation (apply the clock to the raw timestamps), classify (policy.ts), and act:
//   - hibernate -> core `coldStore` (the VM is already saved + stopped, so no game save)
//   - force-stop -> a forced powerOff (the leaked VM's watcher is dead; no clean save is possible)
// Lifecycle orchestration stays in core (`coldStore`); the watchdog only adds the sweep policy + glue.
// All collaborators are injected, so the whole pass is unit-testable with fakes; the real GCE lister is
// the only I/O and is wired in the app.

import { coldStore, type ArchivePort, type ComputePort, type ComputeSpec } from '@bonfire/core';
import type { HeartbeatReader } from '@bonfire/heartbeat';
import { classify, type SweepConfig, type SweepDecision } from './policy.js';

// One server as the platform sees it, before the clock is applied (raw timestamps from the lister).
export interface ServerInstance {
  name: string;
  state: 'running' | 'stopped' | 'other';
  stoppedAt?: Date; // when it last entered TERMINATED (GCE lastStopTimestamp), if stopped
}

// Enumerates the Bonfire servers. The ComputePort is per-handle (no list), and a hibernated server has
// no heartbeat to discover it by, so enumeration is its own capability — GCE-backed in the app.
export interface InstanceLister {
  list(): Promise<ServerInstance[]>;
}

export interface SweepPorts {
  lister: InstanceLister;
  heartbeat: HeartbeatReader;
  compute: ComputePort;
  archive: ArchivePort;
}

export interface SweepResult {
  name: string;
  decision: SweepDecision;
  acted: boolean;
  error?: string; // set if the action threw (the sweep isolates per-server failures and continues)
}

export async function runSweep(ports: SweepPorts, cfg: SweepConfig, now: Date): Promise<SweepResult[]> {
  const instances = await ports.lister.list();
  const results: SweepResult[] = [];

  for (const inst of instances) {
    const rec = await ports.heartbeat.read(inst.name);
    const heartbeatAgeMs = rec === null ? null : now.getTime() - rec.publishedAt.getTime();
    const stoppedForMs = inst.stoppedAt === undefined ? null : now.getTime() - inst.stoppedAt.getTime();
    const decision = classify({ name: inst.name, state: inst.state, stoppedForMs, heartbeatAgeMs }, cfg);

    // A failure on one server (e.g. a transient GCE error) must not abort the whole sweep.
    try {
      await act(ports, inst.name, decision);
      results.push({ name: inst.name, decision, acted: decision.action !== 'none' });
    } catch (err) {
      results.push({ name: inst.name, decision, acted: false, error: messageOf(err) });
    }
  }

  return results;
}

async function act(ports: SweepPorts, name: string, decision: SweepDecision): Promise<void> {
  switch (decision.action) {
    case 'hibernate':
      // coldStore only uses the spec for its return value (discarded here) and the handle for its ops.
      await coldStore(
        { compute: ports.compute, archive: ports.archive },
        { spec: nominalSpec(name), handle: { id: name } },
        { archiveId: name },
      );
      return;
    case 'force-stop':
      await ports.compute.powerOff({ id: name }, { forced: true });
      return;
    case 'none':
      return;
  }
}

function nominalSpec(name: string): ComputeSpec {
  return { name, image: '', env: {}, ports: [], volumes: [] };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
