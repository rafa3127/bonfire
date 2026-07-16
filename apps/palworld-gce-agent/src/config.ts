// Env parsing for the in-VM idle-watch agent (ADR 0010 D1). Deliberately small: the agent watches the
// LOCAL server, so there is no GCP target, no image and no game host to configure — the project/zone/
// instance are read at runtime from the metadata server, and the host is localhost. It needs only the
// REST credentials to talk to the local Palworld API, the poll cadence, and the same session tuning the
// domain uses to decide when to rest.

import { z } from 'zod';
import type { SessionConfig } from '@bonfire/core';

const EnvSchema = z.object({
  ADMIN_PASSWORD: z.string().min(1, 'ADMIN_PASSWORD is required'),
  REST_PORT: z.coerce.number().int().positive().default(8212),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),

  // Domain / session tuning (ms unless noted). Mirrors the cloud composition root's defaults so the
  // in-VM rest decision matches what an operator would expect.
  EMBER_GRACE_MS: z.coerce.number().int().positive().default(600_000),
  KINDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(900_000), // generous: the game may still be booting when the agent starts
  DOUSING_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  UNREACHABLE_GRACE_MS: z.coerce.number().int().positive().default(120_000),
  GRACE_SECONDS: z.coerce.number().int().nonnegative().default(30),

  // Player-status heartbeat (ADR 0013 D5). When HEARTBEAT_BUCKET is set, the agent publishes a heartbeat
  // each poll to that GCS bucket, so the firewalled REST stays private yet the watchdog + Discord front
  // door can see liveness/roster. Unset (e.g. a local smoke run) -> no publishing.
  HEARTBEAT_BUCKET: z.string().min(1).optional(),
  HEARTBEAT_PREFIX: z.string().default('heartbeats/'),

  // Ready announcement (ADR 0018 D1). When the channel webhook URL is set, the agent posts "ready to
  // join" on its first KINDLING -> LIT transition, at <external IP from the metadata server>:<GAME_PORT>.
  // Unset (e.g. a local smoke run) -> silent. GAME_PORT is the game's public join port, not the REST port.
  DISCORD_CHANNEL_WEBHOOK_URL: z.string().url().optional(),
  GAME_PORT: z.coerce.number().int().positive().default(8211),
});

export interface AgentConfig {
  session: SessionConfig;
  game: { restPort: number; adminPassword: string };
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
    game: { restPort: e.REST_PORT, adminPassword: e.ADMIN_PASSWORD },
    pollIntervalMs: e.POLL_INTERVAL_MS,
    ...(e.HEARTBEAT_BUCKET !== undefined
      ? { heartbeat: { bucket: e.HEARTBEAT_BUCKET, prefix: e.HEARTBEAT_PREFIX } }
      : {}),
    ...(e.DISCORD_CHANNEL_WEBHOOK_URL !== undefined
      ? { announce: { webhookUrl: e.DISCORD_CHANNEL_WEBHOOK_URL, gamePort: e.GAME_PORT } }
      : {}),
  };
}
