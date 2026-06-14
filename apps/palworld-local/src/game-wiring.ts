// Wiring for the GameServerPort: the real PalworldServer (Palworld REST API).

import { PalworldServer } from '@bonfire/game-palworld';
import type { GameServerPort } from '@bonfire/core';
import type { GameConnection } from './config.js';

export function createGameServer(connection: GameConnection): GameServerPort {
  return new PalworldServer({
    baseUrl: `http://${connection.host}:${connection.restPort}`,
    adminPassword: connection.adminPassword,
  });
}
