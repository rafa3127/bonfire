// Player-status heartbeat (ADR 0012 D5.1). Because the game REST stays firewalled (ADR 0011), the
// external Discord front door cannot query player counts/names directly. The in-VM agent PUBLISHES a
// heartbeat (player list + liveness) to a store both control planes can reach; the front door READS
// it to answer /status and /who. Types only here — the publisher (agent side) and a real GCS-backed
// reader are wired in the deferred cloud run; the request/response handler depends on the reader.

import type { PlayerInfo } from '@bonfire/core';

export interface Heartbeat {
  readonly online: boolean; // is the game server reachable right now
  readonly address?: string; // where it is reachable (ip:port), when known
  readonly players: readonly PlayerInfo[];
}

export interface HeartbeatReader {
  // The latest heartbeat for a server id, or null if none has been published (e.g. it is dark).
  read(id: string): Promise<Heartbeat | null>;
}
