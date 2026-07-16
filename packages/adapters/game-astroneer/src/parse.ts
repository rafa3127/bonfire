// Pure parsing of the Astroneer console responses into domain shapes. zod validates at the
// boundary; kept separate from the adapter so it is 100% unit-testable (same split as game-palworld).

import { z } from 'zod';
import type { PlayerInfo } from '@bonfire/core';

// DSListPlayers: `playerInfo` lists every player the SAVE has ever seen; only `inGame: true` rows
// are currently connected. `playerName` can be empty for reserved/unclaimed slots — dropped, the
// domain contract promises named players.
const PlayersResponse = z.object({
  playerInfo: z
    .array(
      z
        .object({
          playerName: z.string(),
          playerGuid: z.string().optional(),
          inGame: z.boolean(),
        })
        .passthrough(),
    )
    .default([]),
});

export function parsePlayers(body: unknown): PlayerInfo[] {
  return PlayersResponse.parse(body)
    .playerInfo.filter((p) => p.inGame && p.playerName !== '')
    .map(
      (p): PlayerInfo => ({
        name: p.playerName,
        ...(p.playerGuid !== undefined ? { playerId: p.playerGuid } : {}),
      }),
    );
}

// DSServerStatistics: the fields the domain cares about; everything else passes through untouched.
const StatisticsResponse = z
  .object({
    build: z.string().optional(),
    playersInGame: z.number().int().nonnegative().optional(),
  })
  .passthrough();

export interface ServerStatistics {
  readonly players: number;
  readonly version?: string;
}

export function parseStatistics(body: unknown): ServerStatistics {
  const stats = StatisticsResponse.parse(body);
  return {
    players: stats.playersInGame ?? 0,
    ...(stats.build !== undefined ? { version: stats.build } : {}),
  };
}
