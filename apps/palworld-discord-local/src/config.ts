// Env parsing at the composition-root boundary (zod). Turns raw env into the validated, already-
// typed shapes the rest of the app consumes: the Discord connection, a ComputeSpec for the
// container, the game-server connection details, and the hibernate/wake settings. Unlike
// palworld-local there is no watch loop here — the Discord front door is request/response
// (ADR 0012 D-form), so the auto-rest tuning knobs do not apply.

import { z } from 'zod';
import type { ComputeSpec } from '@bonfire/core';

const EnvSchema = z.object({
  DISCORD_BOT_TOKEN: z.string().min(1, 'DISCORD_BOT_TOKEN is required'),
  DISCORD_APP_ID: z.string().min(1, 'DISCORD_APP_ID is required'),
  DISCORD_GUILD_ID: z.string().min(1, 'DISCORD_GUILD_ID is required'),
  // Channel webhook for out-of-band announcements (the ADR 0012 D6 result flow: "ready to join").
  // Optional: without it the bot still works, it just never announces readiness.
  DISCORD_CHANNEL_WEBHOOK_URL: z.string().url().optional(),
  // When set, only interactions from this channel are served — the single-entry version of the
  // channel -> server routing that a multi-game guild will grow into (one channel per game).
  DISCORD_CHANNEL_ID: z.string().optional(),
  READY_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(10_000),
  READY_TIMEOUT_MS: z.coerce.number().int().positive().default(900_000), // first boot downloads via SteamCMD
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
  GRACE_SECONDS: z.coerce.number().int().nonnegative().default(30),
  ARCHIVE_DIR: z.string().default('.bonfire/archives'), // cold-storage dir for hibernate/wake (ADR 0006)
});

export interface DiscordConnection {
  botToken: string;
  appId: string;
  guildId: string;
  channelWebhookUrl: string | undefined; // readiness announcements (undefined = feature off)
  channelId: string | undefined; // undefined = serve any channel
}

export interface GameConnection {
  host: string;
  gamePort: number; // the UDP port players join on — what the readiness announcement advertises
  rconPort: number;
  restPort: number;
  adminPassword: string;
}

export interface AppConfig {
  discord: DiscordConnection;
  spec: ComputeSpec;
  game: GameConnection;
  archiveDir: string; // where hibernate/wake store the cold archive
  graceSeconds: number; // in-game grace passed to save-and-shutdown on hibernate
  readiness: { pollIntervalMs: number; timeoutMs: number };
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

  return {
    discord: {
      botToken: e.DISCORD_BOT_TOKEN,
      appId: e.DISCORD_APP_ID,
      guildId: e.DISCORD_GUILD_ID,
      channelWebhookUrl: e.DISCORD_CHANNEL_WEBHOOK_URL,
      channelId: e.DISCORD_CHANNEL_ID,
    },
    spec,
    game: {
      host: e.HOST,
      gamePort: e.GAME_PORT,
      rconPort: e.RCON_PORT,
      restPort: e.REST_PORT,
      adminPassword: e.ADMIN_PASSWORD,
    },
    archiveDir: e.ARCHIVE_DIR,
    graceSeconds: e.GRACE_SECONDS,
    readiness: { pollIntervalMs: e.READY_POLL_INTERVAL_MS, timeoutMs: e.READY_TIMEOUT_MS },
  };
}
