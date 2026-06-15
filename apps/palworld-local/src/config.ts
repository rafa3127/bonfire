// Env parsing at the composition-root boundary (zod). Turns raw env into the validated, already-
// typed shapes the rest of the app consumes: a ComputeSpec for the container, a SessionConfig for
// the domain, the poll interval, and the game-server connection details.

import { z } from 'zod';
import type { ComputeSpec, SessionConfig } from '@bonfire/core';

const EnvSchema = z.object({
  ADMIN_PASSWORD: z.string().min(1, 'ADMIN_PASSWORD is required'),
  SERVER_NAME: z.string().default('Bonfire Palworld'),
  IMAGE: z.string().default('thijsvanloef/palworld-server-docker:latest'),
  PLATFORM: z.string().default('linux/amd64'),
  CONTAINER_NAME: z.string().default('palworld'),
  VOLUME: z.string().default('palworld-saves'),
  HOST: z.string().default('127.0.0.1'),
  GAME_PORT: z.coerce.number().int().positive().default(8211),
  RCON_PORT: z.coerce.number().int().positive().default(25575),
  REST_PORT: z.coerce.number().int().positive().default(8212),
  PLAYERS: z.coerce.number().int().positive().default(16),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),
  EMBER_GRACE_MS: z.coerce.number().int().positive().default(600_000),
  KINDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(600_000),
  DOUSING_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  UNREACHABLE_GRACE_MS: z.coerce.number().int().positive().default(120_000),
  GRACE_SECONDS: z.coerce.number().int().nonnegative().default(30),
  ARCHIVE_DIR: z.string().default('.bonfire/archives'), // cold-storage dir for hibernate/wake (ADR 0006)
});

export interface GameConnection {
  host: string;
  rconPort: number;
  restPort: number;
  adminPassword: string;
}

export interface AppConfig {
  spec: ComputeSpec;
  session: SessionConfig;
  pollIntervalMs: number;
  game: GameConnection;
  archiveDir: string; // where hibernate/wake store the cold archive
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const e = EnvSchema.parse(env);

  const spec: ComputeSpec = {
    name: e.CONTAINER_NAME,
    image: e.IMAGE,
    platform: e.PLATFORM,
    // ADMIN_PASSWORD is the single source of truth: it feeds the container env here and the
    // RCON/REST credentials below.
    env: {
      ADMIN_PASSWORD: e.ADMIN_PASSWORD,
      SERVER_NAME: e.SERVER_NAME,
      PLAYERS: String(e.PLAYERS),
      COMMUNITY: 'false',
      RCON_ENABLED: 'true',
      RCON_PORT: String(e.RCON_PORT),
      REST_API_ENABLED: 'true',
      REST_API_PORT: String(e.REST_PORT),
    },
    ports: [
      { port: e.GAME_PORT, protocol: 'udp' },
      { port: e.RCON_PORT, protocol: 'tcp' },
      { port: e.REST_PORT, protocol: 'tcp' },
    ],
    volumes: [{ name: e.VOLUME, mountPath: '/palworld' }],
  };

  const session: SessionConfig = {
    emberGraceMs: e.EMBER_GRACE_MS,
    kindleTimeoutMs: e.KINDLE_TIMEOUT_MS,
    dousingTimeoutMs: e.DOUSING_TIMEOUT_MS,
    unreachableGraceMs: e.UNREACHABLE_GRACE_MS,
    defaultGraceSeconds: e.GRACE_SECONDS,
  };

  return {
    spec,
    session,
    pollIntervalMs: e.POLL_INTERVAL_MS,
    game: { host: e.HOST, rconPort: e.RCON_PORT, restPort: e.REST_PORT, adminPassword: e.ADMIN_PASSWORD },
    archiveDir: e.ARCHIVE_DIR,
  };
}
