// Wiring for the GameServerPort: the real PalworldServer (Palworld REST API). The signature matches
// the CommandHandler's `gameAt` port — build a client for whatever host the compute reports; in the
// local slice that host is always this machine.

import { PalworldServer } from '@bonfire/game-palworld';
import type { GameServerPort } from '@bonfire/core';
import type { GameConnection } from './config.js';

export function gameAt(host: string, connection: GameConnection): GameServerPort {
  return new PalworldServer({
    baseUrl: `http://${host}:${connection.restPort}`,
    adminPassword: connection.adminPassword,
  });
}
