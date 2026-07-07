// A HeartbeatReader for the local slice. In the cloud the game REST is firewalled, so `/status` and
// `/who` read a heartbeat the in-VM agent publishes to GCS (ADR 0012 D5.1). Locally there is no
// firewall — the front door and the game share this machine — so instead of a published heartbeat
// this reader probes the game REST directly and synthesizes one on the spot.

import type { GameServerPort } from '@bonfire/core';
import type { HeartbeatReader, HeartbeatRecord } from '@bonfire/heartbeat';

export class LocalProbeHeartbeat implements HeartbeatReader {
  constructor(private readonly game: GameServerPort) {}

  // `null` mirrors "nothing published": an unreachable game reads as dark, not as an error.
  async read(_id: string): Promise<HeartbeatRecord | null> {
    const status = await this.game.status();
    if (status.tag === 'Unreachable') return null;
    const players = await this.game.getActivePlayers();
    return { heartbeat: { online: true, players }, publishedAt: new Date() };
  }
}
