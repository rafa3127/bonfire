import { describe, expect, it } from 'vitest';
import type { GameServerPort, GameStatus } from '@bonfire/core';
import { announceWhenReady } from './announce-ready.js';

const noSleep = () => Promise.resolve();

// A game whose status follows a script: one entry per probe, last entry repeats.
function scriptedGame(script: GameStatus[]): GameServerPort {
  let probe = 0;
  return {
    status: async () => script[Math.min(probe++, script.length - 1)],
    getActivePlayers: async () => [],
    saveAndShutdown: async () => {
      throw new Error('not under test');
    },
  };
}

const OPTS = { pollIntervalMs: 10, timeoutMs: 30 };
const UP: GameStatus = { tag: 'Online', players: 0 };
const DOWN: GameStatus = { tag: 'Unreachable' };

describe('announceWhenReady', () => {
  it('stays silent when the game already answers on the first probe (nothing was started)', async () => {
    const posts: string[] = [];
    await announceWhenReady(scriptedGame([UP]), async (m) => void posts.push(m), 'h:1', OPTS, noSleep);
    expect(posts).toEqual([]);
  });

  it('announces the join address once the game comes up', async () => {
    const posts: string[] = [];
    await announceWhenReady(scriptedGame([DOWN, DOWN, UP]), async (m) => void posts.push(m), 'localhost:8211', OPTS, noSleep);
    expect(posts).toEqual(['🔥 The bonfire is ready — join at `localhost:8211`!']);
  });

  it('warns when the game never comes up within the timeout', async () => {
    const posts: string[] = [];
    await announceWhenReady(scriptedGame([DOWN]), async (m) => void posts.push(m), 'h:1', OPTS, noSleep);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatch(/did not become ready/);
  });
});
