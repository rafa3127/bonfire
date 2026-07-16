// Wiring for the GameServerPort: the real AstroneerServer (TCP console, ADR 0017).

import { AstroneerServer } from '@bonfire/game-astroneer';
import type { GameServerPort } from '@bonfire/core';
import type { GameConnection } from './config.js';

export function createGameServer(connection: GameConnection): GameServerPort {
  return new AstroneerServer({
    host: connection.host,
    consolePort: connection.consolePort,
    consolePassword: connection.consolePassword,
  });
}
