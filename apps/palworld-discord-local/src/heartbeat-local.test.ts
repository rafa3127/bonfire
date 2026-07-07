import { describe, expect, it } from 'vitest';
import type { GameServerPort, GameStatus, PlayerInfo } from '@bonfire/core';
import { LocalProbeHeartbeat } from './heartbeat-local.js';

function stubGame(status: GameStatus, players: PlayerInfo[] = []): GameServerPort {
  return {
    status: async () => status,
    getActivePlayers: async () => players,
    saveAndShutdown: async () => {
      throw new Error('not under test');
    },
  };
}

describe('LocalProbeHeartbeat', () => {
  it('returns null when the game is unreachable (reads as dark, like an unpublished heartbeat)', async () => {
    const reader = new LocalProbeHeartbeat(stubGame({ tag: 'Unreachable' }));
    expect(await reader.read('palworld')).toBeNull();
  });

  it('synthesizes a fresh online heartbeat with the live player list', async () => {
    const players = [{ name: 'solaire' }, { name: 'siegmeyer' }];
    const reader = new LocalProbeHeartbeat(stubGame({ tag: 'Online', players: 2 }, players));
    const record = await reader.read('palworld');
    expect(record?.heartbeat).toEqual({ online: true, players });
    expect(record?.publishedAt).toBeInstanceOf(Date);
  });
});
