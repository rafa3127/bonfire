// Env parsing for the in-VM idle-watch agent (ADR 0010 D1), Astroneer flavor (ADR 0019 D3) — the
// structural twin of palworld-gce-agent's config, differing ONLY in the game's control plane: the
// local server is reached through its single-client TCP console (ADR 0017), so CONSOLE_* replaces
// the Palworld agent's ADMIN_PASSWORD/REST_PORT. Deliberately small: the agent watches the LOCAL
// server, so there is no GCP target, no image and no game host to configure — the project/zone/
// instance are read at runtime from the metadata server, and the host is localhost.

import { z } from 'zod';
import type { SessionConfig } from '@bonfire/core';

const EnvSchema = z.object({
  CONSOLE_PASSWORD: z.string().min(1, 'CONSOLE_PASSWORD is required'),
  // 1234 pinned: the server's own INI rewrite drops an explicit ConsolePort, so the console listens
  // on the game default regardless (Milestone 6, live finding).
  CONSOLE_PORT: z.coerce.number().int().positive().default(1234),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),

  // Domain / session tuning (ms unless noted). Mirrors the cloud composition root's defaults so the
  // in-VM rest decision matches what an operator would expect. The front door forwards Astroneer's
  // 30-min ember grace through this env (ADR 0019 D1) — the default here stays the platform's 10.
  EMBER_GRACE_MS: z.coerce.number().int().positive().default(600_000),
  KINDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(900_000), // generous: Wine + the game may still be booting when the agent starts
  DOUSING_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  UNREACHABLE_GRACE_MS: z.coerce.number().int().positive().default(120_000),
  GRACE_SECONDS: z.coerce.number().int().nonnegative().default(30),

  // Player-status heartbeat (ADR 0013 D5). When HEARTBEAT_BUCKET is set, the agent publishes a heartbeat
  // each poll to that GCS bucket, so the firewalled console stays private yet the watchdog + Discord front
  // door can see liveness/roster. Unset (e.g. a local smoke run) -> no publishing.
  HEARTBEAT_BUCKET: z.string().min(1).optional(),
  HEARTBEAT_PREFIX: z.string().default('heartbeats/'),

  // Ready announcement (ADR 0018 D1). When the channel webhook URL is set, the agent posts "ready to
  // join" on its first KINDLING -> LIT transition, at <external IP from the metadata server>:<GAME_PORT>.
  // Unset (e.g. a local smoke run) -> silent. GAME_PORT is the game's public join port, not the console port.
  DISCORD_CHANNEL_WEBHOOK_URL: z.string().url().optional(),
  GAME_PORT: z.coerce.number().int().positive().default(8777),
});

export interface AgentConfig {
  session: SessionConfig;
  game: { consolePort: number; consolePassword: string };
  pollIntervalMs: number;
  heartbeat?: { bucket: string; prefix: string };
  announce?: { webhookUrl: string; gamePort: number };
}

export function loadConfig(env: Record<string, string | undefined>): AgentConfig {
  const e = EnvSchema.parse(env);
  return {
    session: {
      emberGraceMs: e.EMBER_GRACE_MS,
      kindleTimeoutMs: e.KINDLE_TIMEOUT_MS,
      dousingTimeoutMs: e.DOUSING_TIMEOUT_MS,
      unreachableGraceMs: e.UNREACHABLE_GRACE_MS,
      defaultGraceSeconds: e.GRACE_SECONDS,
    },
    game: { consolePort: e.CONSOLE_PORT, consolePassword: e.CONSOLE_PASSWORD },
    pollIntervalMs: e.POLL_INTERVAL_MS,
    ...(e.HEARTBEAT_BUCKET !== undefined
      ? { heartbeat: { bucket: e.HEARTBEAT_BUCKET, prefix: e.HEARTBEAT_PREFIX } }
      : {}),
    ...(e.DISCORD_CHANNEL_WEBHOOK_URL !== undefined
      ? { announce: { webhookUrl: e.DISCORD_CHANNEL_WEBHOOK_URL, gamePort: e.GAME_PORT } }
      : {}),
  };
}
