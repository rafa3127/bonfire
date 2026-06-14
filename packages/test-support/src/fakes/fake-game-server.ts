// FakeGameServer — in-memory GameServerPort. Controllable player list and reachability so higher
// level tests can drive LIT/EMBERS/reignite scenarios without a real server.

import type { GameServerPort, GameStatus, PlayerInfo } from '@bonfire/core';

export class FakeGameServer implements GameServerPort {
  private players: PlayerInfo[] = [];
  private reachable = true;

  readonly calls: { saveAndShutdown: Array<{ graceSeconds: number; message?: string }> } = {
    saveAndShutdown: [],
  };

  setPlayers(players: PlayerInfo[]): void {
    this.players = [...players];
  }

  setReachable(reachable: boolean): void {
    this.reachable = reachable;
  }

  async status(): Promise<GameStatus> {
    return this.reachable ? { tag: 'Online', players: this.players.length } : { tag: 'Unreachable' };
  }

  async getActivePlayers(): Promise<PlayerInfo[]> {
    return [...this.players];
  }

  async saveAndShutdown(opts: { graceSeconds: number; message?: string }): Promise<void> {
    this.calls.saveAndShutdown.push(opts);
    this.players = [];
    this.reachable = false; // the server goes down after a save + shutdown
  }
}
