// Env parsing at the composition-root boundary (zod) — the astroneer-local sibling of
// palworld-local (ADR 0017 D3): same shapes, different game. The container is a community Wine
// wrapper (the server binary is Windows-only); barumel/docker-astroneer-server generates the
// game's .ini config from ASTRO_SERVER_* env vars at boot, which fits ComputeSpec.env exactly.
//
// KNOWN LIVE RISK (recorded per the runbook discipline): the image does not document env vars for
// the console (ConsolePort/ConsolePassword in AstroServerSettings.ini) — the control channel this
// slice's GameServerPort speaks. CONSOLE_* rides in the env anyway (harmless if ignored); if the
// first live boot shows the console closed, the fix is an INI edit on the volume or an image
// switch — a composition detail, invisible to the adapter.

import { z } from 'zod';
import type { ComputeSpec, SessionConfig } from '@bonfire/core';

const EnvSchema = z.object({
  SERVER_PASSWORD: z.string().min(1, 'SERVER_PASSWORD is required (the image refuses to start without one)'),
  OWNER_NAME: z.string().min(1, 'OWNER_NAME is required (Steam name of the server owner/admin)'),
  SERVER_NAME: z.string().default('Bonfire Astroneer'),
  CONSOLE_PASSWORD: z.string().min(1, 'CONSOLE_PASSWORD is required (the control channel is a raw TCP console)'),
  // Astroneer clients validate the add-server URL against the address the server registers with
  // (PlayFab); unset, the image auto-resolves the WAN IP — unreachable from inside the LAN. For
  // local/LAN play this must be the host's LAN address (live finding).
  PUBLIC_IP: z.string().optional(),
  IMAGE: z.string().default('barumel/docker-astroneer-server:latest'),
  PLATFORM: z.string().default('linux/amd64'),
  CONTAINER_NAME: z.string().default('astroneer'),
  VOLUME: z.string().default('astroneer-saves'),
  HOST: z.string().default('127.0.0.1'),
  GAME_PORT: z.coerce.number().int().positive().default(8777),
  CONSOLE_PORT: z.coerce.number().int().positive().default(1234),
  AUTO_SAVE_INTERVAL_S: z.coerce.number().int().positive().default(60),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),
  EMBER_GRACE_MS: z.coerce.number().int().positive().default(600_000),
  KINDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(900_000), // Wine + SteamCMD first boot is SLOW
  DOUSING_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  UNREACHABLE_GRACE_MS: z.coerce.number().int().positive().default(120_000),
  GRACE_SECONDS: z.coerce.number().int().nonnegative().default(30),
  ARCHIVE_DIR: z.string().default('.bonfire/archives'), // cold-storage dir for hibernate/wake (ADR 0006)
});

export interface GameConnection {
  host: string;
  consolePort: number;
  consolePassword: string;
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
    env: {
      ASTRO_SERVER_NAME: e.SERVER_NAME,
      ASTRO_SERVER_OWNER_NAME: e.OWNER_NAME,
      ASTRO_SERVER_PASSWORD: e.SERVER_PASSWORD,
      ASTRO_SERVER_PORT: String(e.GAME_PORT),
      ASTRO_SERVER_AUTO_SAVE_INTERVAL: String(e.AUTO_SAVE_INTERVAL_S),
      // The control channel (see the header note): undocumented in the image, declared anyway.
      CONSOLE_PORT: String(e.CONSOLE_PORT),
      CONSOLE_PASSWORD: e.CONSOLE_PASSWORD,
      ...(e.PUBLIC_IP === undefined ? {} : { ASTRO_SERVER_PUBLIC_IP: e.PUBLIC_IP }),
    },
    ports: [
      { port: e.GAME_PORT, protocol: 'udp' }, // the game port leads (same convention as palworld)
      { port: e.CONSOLE_PORT, protocol: 'tcp' },
    ],
    // The whole install dir, not just Astro/Saved: the image bakes /astroneer as steam-owned and
    // its entrypoint never chowns, so a mount deeper inside leaves docker-created root-owned
    // parents that break SteamCMD's commit (live finding). Same pattern as palworld-local: the
    // volume carries binaries + saves, so re-kindles skip the SteamCMD download.
    volumes: [{ name: e.VOLUME, mountPath: '/astroneer' }],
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
    game: { host: e.HOST, consolePort: e.CONSOLE_PORT, consolePassword: e.CONSOLE_PASSWORD },
    archiveDir: e.ARCHIVE_DIR,
  };
}
