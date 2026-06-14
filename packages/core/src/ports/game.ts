// GameServerPort — talks to the running game server's control plane (query players, save, shut down
// cleanly). First impl: PalworldServer (rcon-client + REST). Future: Minecraft, ARK…
// Source of truth for the signatures: docs/01-architecture.md.

export interface PlayerInfo {
  readonly name: string;
  readonly playerId?: string;
  readonly steamId?: string;
}

export type GameStatus =
  | { tag: 'Unreachable' }
  | { tag: 'Online'; players: number; version?: string };

export interface GameServerPort {
  status(): Promise<GameStatus>;
  getActivePlayers(): Promise<PlayerInfo[]>;
  saveAndShutdown(opts: { graceSeconds: number; message?: string }): Promise<void>;
}
