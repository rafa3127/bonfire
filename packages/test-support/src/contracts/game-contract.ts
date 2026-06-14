// Reusable GameServerPort contract. Runs against FakeGameServer (unit) and PalworldServer
// (integration). Kept behavioral and timing-agnostic so it is not flaky against a real server.

import { describe, expect, it } from 'vitest';
import type { GameServerPort } from '@bonfire/core';

export function gameContract(
  name: string,
  makeSubject: () => GameServerPort | Promise<GameServerPort>,
): void {
  describe(`GameServerPort contract — ${name}`, () => {
    it('status returns a well-formed GameStatus', async () => {
      const game = await makeSubject();
      const status = await game.status();
      if (status.tag === 'Online') {
        expect(typeof status.players).toBe('number');
      } else {
        expect(status.tag).toBe('Unreachable');
      }
    });

    it('getActivePlayers returns an array of named players', async () => {
      const game = await makeSubject();
      const players = await game.getActivePlayers();
      expect(Array.isArray(players)).toBe(true);
      for (const player of players) {
        expect(player.name).toBeTruthy();
      }
    });

    it('saveAndShutdown resolves for a valid grace', async () => {
      const game = await makeSubject();
      await expect(game.saveAndShutdown({ graceSeconds: 0 })).resolves.toBeUndefined();
    });
  });
}
