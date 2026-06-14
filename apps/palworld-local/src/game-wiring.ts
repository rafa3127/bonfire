// SEAM for the GameServerPort implementation. The real PalworldServer (RCON + REST) lives in
// @bonfire/game-palworld, which is not implemented yet. Until then, wiring the CLI against a real
// server fails loudly here rather than silently doing nothing. Everything else of the slice (domain,
// ports, executor, compute-docker, comms-console, the watch loop) is done and tested.

import type { GameServerPort } from '@bonfire/core';
import type { GameConnection } from './config.js';

export function createGameServer(connection: GameConnection): GameServerPort {
  void connection;
  throw new Error(
    'game adapter not wired yet: @bonfire/game-palworld (PalworldServer) is pending — ' +
      'run the WatchEngine tests to see the full kindle -> auto-rest cycle against the fakes.',
  );
}
