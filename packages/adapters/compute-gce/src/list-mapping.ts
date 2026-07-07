// Pure mapping from a listed GCE instance to the watchdog's ServerInstance (ADR 0013 D3). No SDK
// import (mirrors mapping.ts): the lister glue passes the raw fields in. Selection is by network tag —
// every game VM carries it (provision stamps it for the firewall rule), while ephemeral reader workers
// do not, so the sweep never sees them by construction.

import type { ServerInstance } from '@bonfire/watchdog';

// The slice of a GCE instance this mapping consumes (structural, SDK-free).
export interface ListedInstance {
  name?: string | null;
  status?: string | null;
  tags?: { items?: string[] | null } | null;
  lastStopTimestamp?: string | null;
}

export function toServerInstance(inst: ListedInstance, networkTag: string): ServerInstance | null {
  if (inst.tags?.items?.includes(networkTag) !== true) return null; // not a Bonfire server
  if (inst.name == null || inst.name === '') return null; // unaddressable: nothing to act on
  const state = toSweepState(inst.status);
  // stoppedAt only makes sense on a stopped server: GCE keeps lastStopTimestamp from PREVIOUS stops
  // even while RUNNING, and the hibernate decision must never read a stale age off a live server.
  return state === 'stopped'
    ? { name: inst.name, state, ...stoppedAtOf(inst.lastStopTimestamp) }
    : { name: inst.name, state };
}

function toSweepState(status: string | null | undefined): ServerInstance['state'] {
  switch (status) {
    case 'RUNNING':
      return 'running';
    case 'TERMINATED':
    case 'SUSPENDED':
      return 'stopped';
    default:
      // Transitional (PROVISIONING/STAGING/STOPPING/...) or unknown — the policy leaves 'other' alone,
      // and the next sweep sees whatever it settled into.
      return 'other';
  }
}

// GCE stamps lastStopTimestamp (RFC3339) when an instance stops. Missing or unparsable -> omitted:
// stoppedForMs stays null downstream and the policy never hibernates on an unknown age (safe default).
function stoppedAtOf(raw: string | null | undefined): { stoppedAt: Date } | Record<string, never> {
  if (raw == null || raw === '') return {};
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? {} : { stoppedAt: at };
}
