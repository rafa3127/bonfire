import { describe, expect, it } from 'vitest';
import { parsePlayers } from './parse.js';

describe('parsePlayers', () => {
  it('maps name, playerId and userId->steamId, omitting absent fields', () => {
    const body = {
      players: [
        { name: 'Ash', playerId: '1', userId: 'steam_1', ping: 12 },
        { name: 'Solaire' },
      ],
    };
    expect(parsePlayers(body)).toEqual([
      { name: 'Ash', playerId: '1', steamId: 'steam_1' },
      { name: 'Solaire' },
    ]);
  });

  it('defaults to an empty list when players is absent', () => {
    expect(parsePlayers({})).toEqual([]);
    expect(parsePlayers({ players: [] })).toEqual([]);
  });

  it('throws on a malformed payload', () => {
    expect(() => parsePlayers({ players: [{ ping: 1 }] })).toThrow(); // missing name
    expect(() => parsePlayers({ players: 'nope' })).toThrow();
  });
});
