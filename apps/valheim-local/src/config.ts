// Env parsing at the composition-root boundary (zod) — the valheim-local sibling of palworld-local
// / astroneer-local, but a DELIBERATELY THIN slice: this app drives ONLY the ComputePort (the real
// DockerCompute) with MANUAL on/off. There is no watch loop, no auto-rest, no comms/heartbeat/archive
// and no game adapter here — on purpose.
//
// WHY no game adapter (recorded honestly, same spirit as ADR 0017's Astroneer no-ops): Valheim's
// dedicated server has NO network control plane for save/shutdown (no REST like Palworld, no TCP
// console like Astroneer). Reads would go over Steam A2S/UDP, and the world is saved by the game on
// a periodic autosave AND on a graceful SIGTERM — which is exactly what `DockerCompute.powerOff`
// (`container.stop()`) delivers. So for the stated goal ("Loyo turns it on, we all play, he turns it
// off by hand") the only piece that must be REAL is the container. The rest is intentionally absent.
//
// The container image is `lloesche/valheim-server`: env-driven config, SteamCMD download of the
// dedicated server on first boot, traps SIGTERM to save+exit cleanly, and supports crossplay (a
// join-code path so friends connect without any router port-forwarding). It maps onto ComputeSpec.env
// exactly, so this file stays a pure zod→spec mapping like its siblings.

import { z } from 'zod';
import type { ComputeSpec } from '@bonfire/core';

const EnvSchema = z.object({
  // --- Required ---
  // Valheim refuses to start without a join password, and it must be >= 5 chars and not contained in
  // the server/world name (a game rule, surfaced here at the boundary).
  SERVER_PASSWORD: z.string().min(5, 'SERVER_PASSWORD is required and must be at least 5 characters'),

  // --- Identity (optional; defaults shown) ---
  SERVER_NAME: z.string().default('Bonfire Valheim'),
  WORLD_NAME: z.string().default('BonfireWorld'), // the save file name under /config/worlds_local

  // --- Reachability / joining ---
  // 'true' lists the server in the public community browser; 'false' keeps it off the list (friends
  // still join by crossplay code / direct IP / LAN). Default private.
  SERVER_PUBLIC: z.enum(['true', 'false']).default('false'),
  // Crossplay adds `-crossplay`: friends join via a PlayFab join code with ZERO router config — the
  // easy path for a group. Turn it off only if you specifically want raw direct/LAN connections.
  CROSSPLAY: z.enum(['true', 'false']).default('true'),
  SERVER_PORT: z.coerce.number().int().positive().default(2456), // UDP game port; query port = this + 1

  // --- Container / image (optional; defaults shown) ---
  IMAGE: z.string().default('lloesche/valheim-server:latest'),
  PLATFORM: z.string().default('linux/amd64'),
  CONTAINER_NAME: z.string().default('valheim'),
  VOLUME: z.string().default('valheim-saves'), // named volume for /config (world + configs + backups)
  TZ: z.string().default('Etc/UTC'), // affects log timestamps and the backup/update cron schedules

  // --- Housekeeping (all optional) ---
  // The image can auto-check for Valheim updates on a cron and restart to apply them. Left empty here
  // to DISABLE it by default (no surprise mid-game restarts — manual control). Set e.g. "0 4 * * *"
  // (4am daily) if you want unattended updates. NOTE: when Valheim patches, clients can't join until
  // the server is on the same version, so you'll then update by hand: `bonfire-valheim rest` then
  // `bonfire-valheim kindle` (a fresh boot re-runs SteamCMD and pulls the latest).
  UPDATE_CRON: z.string().default(''),
  // Periodic world backups inside the volume (safety net independent of the live save). Default on.
  BACKUPS: z.enum(['true', 'false']).default('true'),
});

export interface AppConfig {
  spec: ComputeSpec;
  serverPort: number; // surfaced so the CLI can print the join address
  containerName: string;
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const e = EnvSchema.parse(env);

  const serverArgs = e.CROSSPLAY === 'true' ? '-crossplay' : '';

  const spec: ComputeSpec = {
    name: e.CONTAINER_NAME,
    image: e.IMAGE,
    platform: e.PLATFORM,
    env: {
      SERVER_NAME: e.SERVER_NAME,
      WORLD_NAME: e.WORLD_NAME,
      SERVER_PASS: e.SERVER_PASSWORD, // the image's env name for the join password
      SERVER_PORT: String(e.SERVER_PORT),
      SERVER_PUBLIC: e.SERVER_PUBLIC,
      SERVER_ARGS: serverArgs,
      BACKUPS: e.BACKUPS,
      TZ: e.TZ,
      // Only emit UPDATE_CRON when set — empty means "leave the image to its own (disabled) default".
      ...(e.UPDATE_CRON === '' ? {} : { UPDATE_CRON: e.UPDATE_CRON }),
    },
    ports: [
      // ports[0] is the "primary" (players join here) — recorded as the address label by DockerCompute.
      { port: e.SERVER_PORT, protocol: 'udp' }, // game
      { port: e.SERVER_PORT + 1, protocol: 'udp' }, // Steam A2S query
    ],
    // lloesche stores the world, configs, admin lists and backups under /config — the one durable dir.
    // The server binaries live in the container layer (re-downloaded only after `destroy`); manual
    // stop/start reuses the same container, so no re-download between play sessions.
    volumes: [{ name: e.VOLUME, mountPath: '/config' }],
  };

  return { spec, serverPort: e.SERVER_PORT, containerName: e.CONTAINER_NAME };
}
