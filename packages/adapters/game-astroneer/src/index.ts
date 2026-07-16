// @bonfire/game-astroneer — GameServerPort for Astroneer's dedicated server (ADR 0017): the
// Milestone 6 proof that a second game integrates as ONE new adapter, with core, the other
// adapters and the platform untouched. Control plane: the game's single-client TCP console,
// spoken connect-per-command.

export const GAME_ASTRONEER_PACKAGE = '@bonfire/game-astroneer' as const;

export { AstroneerServer } from './astroneer-server.js';
export type { AstroneerServerOptions } from './astroneer-server.js';
export { socketConsole } from './console-client.js';
export type { AstroneerConsole, ConsoleOptions } from './console-client.js';
export { parsePlayers, parseStatistics } from './parse.js';
export type { ServerStatistics } from './parse.js';
