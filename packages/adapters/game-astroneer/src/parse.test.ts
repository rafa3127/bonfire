import { describe, expect, it } from 'vitest';
import { parsePlayers, parseStatistics } from './parse.js';

// Source of truth: ADR 0017 D1 — DSListPlayers lists every player the SAVE has ever seen; only
// inGame rows are connected, and unnamed slots are dropped (the contract promises named players).

describe('parsePlayers (DSListPlayers)', () => {
  it('keeps only connected, named players and maps guid -> playerId', () => {
    const players = parsePlayers({
      playerInfo: [
        { playerName: 'Rafa', playerGuid: 'guid-1', inGame: true, playerCategory: 'Owner', index: 0 },
        { playerName: 'Alba', playerGuid: 'guid-2', inGame: false, playerCategory: 'Unlisted', index: 1 },
        { playerName: '', playerGuid: 'guid-3', inGame: true, playerCategory: 'Unlisted', index: 2 },
      ],
    });
    expect(players).toEqual([{ name: 'Rafa', playerId: 'guid-1' }]);
  });

  it('tolerates a guid-less row (name only)', () => {
    expect(parsePlayers({ playerInfo: [{ playerName: 'Solo', inGame: true }] })).toEqual([{ name: 'Solo' }]);
  });

  it('answers empty for a missing playerInfo array', () => {
    expect(parsePlayers({})).toEqual([]);
  });

  it('rejects a malformed body loudly', () => {
    expect(() => parsePlayers({ playerInfo: [{ inGame: 'yes' }] })).toThrow();
  });
});

describe('parseStatistics (DSServerStatistics)', () => {
  it('maps playersInGame and build, passing unknown fields through silently', () => {
    expect(
      parseStatistics({ build: '1.29.104.0', playersInGame: 3, averageFPS: 29.8, serverName: 'Bonfire Astro' }),
    ).toEqual({ players: 3, version: '1.29.104.0' });
  });

  it('defaults players to 0 and omits version when the fields are absent', () => {
    expect(parseStatistics({})).toEqual({ players: 0 });
  });

  it('rejects a negative player count', () => {
    expect(() => parseStatistics({ playersInGame: -1 })).toThrow();
  });
});
