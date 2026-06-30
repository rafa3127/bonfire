// The player-status heartbeat port (ADR 0012 D5.1, promoted to its own package in ADR 0013 D5).
//
// Because the game REST stays firewalled (ADR 0011), neither the external Discord front door nor the
// idle/leak watchdog can query the live game directly. The in-VM agent PUBLISHES a heartbeat (player
// list + liveness) to a store both control planes can reach; consumers READ it. The port lives here —
// not in `core` (the domain never consumes it) and not in any one adapter (it is shared by the agent,
// the watchdog, and the Discord communicator), so no consumer depends on another's package.

import type { PlayerInfo } from '@bonfire/core';

export interface Heartbeat {
  readonly online: boolean; // is the game server reachable right now
  readonly address?: string; // where it is reachable (ip:port), when known
  readonly players: readonly PlayerInfo[];
}

// A heartbeat plus its freshness. Freshness is the store object's server-side update time, NOT a field
// inside the payload: a publisher-written timestamp would depend on the VM's clock (the same determinism
// trap the export tar avoids). The watchdog uses `publishedAt` to tell a live server from one whose
// in-VM watcher has died (a stale heartbeat = a leak); the Discord front door ignores it.
export interface HeartbeatRecord {
  readonly heartbeat: Heartbeat;
  readonly publishedAt: Date;
}

export interface HeartbeatReader {
  // The latest heartbeat for a server id, or null if none has been published (e.g. it is dark).
  read(id: string): Promise<HeartbeatRecord | null>;
}

export interface HeartbeatPublisher {
  // Publish the current heartbeat for a server id, overwriting the previous one. Called by the in-VM
  // agent each poll; the store stamps the object's update time, which becomes `publishedAt` on read.
  publish(id: string, heartbeat: Heartbeat): Promise<void>;
}
