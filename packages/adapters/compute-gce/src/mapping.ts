// Pure mapping from a GCE instance status (+ optional reachable address) to the domain ComputeState.
// No SDK import, so it stays decoupled from @google-cloud/compute and 100% unit-testable; the adapter
// reads the raw status + external IP off the instance and passes them in. ADR 0008 D4: `health` is
// informational (the domain consumes only the `.tag`), so a running instance is reported 'healthy'
// without any GCE health check; the existing enum suffices (transitional states fold into Running).

import type { ComputeState } from '@bonfire/core';

export function toComputeState(status: string | undefined, address?: string): ComputeState {
  switch (status) {
    case 'PROVISIONING':
    case 'STAGING':
      return { tag: 'Starting' };
    case 'RUNNING':
      return address === undefined
        ? { tag: 'Running', health: 'healthy' }
        : { tag: 'Running', health: 'healthy', address };
    case 'STOPPING':
    case 'SUSPENDING':
      // Transitional toward stopped: not yet stopped, so report a (degraded) Running and let the
      // shell's Dousing wait keep polling until the instance reaches TERMINATED -> Stopped.
      return { tag: 'Running', health: 'unhealthy' };
    case 'TERMINATED':
    case 'SUSPENDED':
      return { tag: 'Stopped' };
    case 'REPAIRING':
      return { tag: 'Failed', reason: 'instance is REPAIRING' };
    default:
      return { tag: 'Failed', reason: `unknown GCE status '${status ?? 'undefined'}'` };
  }
}
