// Pure parsing of the Palworld REST API responses into domain PlayerInfo. zod validates at the
// boundary; kept separate from the adapter so it is 100% unit-testable.

import { z } from 'zod';
import type { PlayerInfo } from '@bonfire/core';

const PlayersResponse = z.object({
  players: z
    .array(
      z
        .object({
          name: z.string(),
          playerId: z.string().optional(),
          userId: z.string().optional(), // Palworld's stable account id (steam_...)
        })
        .passthrough(),
    )
    .default([]),
});

export function parsePlayers(body: unknown): PlayerInfo[] {
  return PlayersResponse.parse(body).players.map(
    (p): PlayerInfo => ({
      name: p.name,
      ...(p.playerId !== undefined ? { playerId: p.playerId } : {}),
      ...(p.userId !== undefined ? { steamId: p.userId } : {}),
    }),
  );
}
