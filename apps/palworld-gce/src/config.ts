// Env parsing at the cloud composition-root boundary (zod). Mirrors palworld-local's config, but
// targets GCP: it yields a ComputeSpec (the SAME shape — the hexagonal promise: a container image,
// ports, a data volume — `GceCompute` reads `image` as the container to run on a COS VM), the GCP
// compute settings, the GCS bucket for hibernate/wake archives, the session config, and the game
// connection. The game HOST is deliberately absent: a cloud VM's IP is dynamic and only known after
// power-on, so it is resolved at runtime from `ComputeState.address` (ADR 0008 D3), not configured.

import { z } from 'zod';
import type { ComputeSpec, SessionConfig } from '@bonfire/core';

const EnvSchema = z.object({
  ADMIN_PASSWORD: z.string().min(1, 'ADMIN_PASSWORD is required'),

  // GCP target.
  GCP_PROJECT: z.string().min(1, 'GCP_PROJECT is required'),
  GCS_BUCKET: z.string().min(1, 'GCS_BUCKET is required'),
  GCP_ZONE: z.string().default('us-central1-a'), // capacity-proven; note the GCS bucket may be elsewhere
  MACHINE_TYPE: z.string().default('e2-standard-4'), // 4 vCPU / 16GB — Palworld is memory-hungry
  DATA_DISK_GB: z.coerce.number().int().positive().default(30), // game install (~8GB via SteamCMD) + world
  NETWORK_TAG: z.string().default('bonfire-game'), // firewall target tag (UDP game port)

  // Palworld container.
  SERVER_NAME: z.string().default('Bonfire Palworld'),
  IMAGE: z.string().default('thijsvanloef/palworld-server-docker:latest'),
  INSTANCE_NAME: z.string().default('palworld'), // GCE VM name + the archive id
  PLAYERS: z.coerce.number().int().positive().default(16),
  GAME_PORT: z.coerce.number().int().positive().default(8211),
  RCON_PORT: z.coerce.number().int().positive().default(25575),
  REST_PORT: z.coerce.number().int().positive().default(8212),

  // Domain / session tuning (ms unless noted). Carried for the in-VM idle watcher (Milestone 5) and
  // used here for the kindle/wake address-wait deadline and the hibernate save grace.
  EMBER_GRACE_MS: z.coerce.number().int().positive().default(600_000),
  KINDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(900_000), // first boot pulls ~8GB via SteamCMD
  DOUSING_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  UNREACHABLE_GRACE_MS: z.coerce.number().int().positive().default(120_000),
  GRACE_SECONDS: z.coerce.number().int().nonnegative().default(30),
});

export interface ComputeConfig {
  project: string;
  zone: string;
  machineType: string;
  dataDiskSizeGb: number;
  networkTag: string;
}

export interface GameConnection {
  restPort: number; // the host is resolved at runtime from the VM's dynamic address
  adminPassword: string;
}

export interface AppConfig {
  spec: ComputeSpec;
  session: SessionConfig;
  bucket: string;
  compute: ComputeConfig;
  game: GameConnection;
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const e = EnvSchema.parse(env);

  const spec: ComputeSpec = {
    name: e.INSTANCE_NAME,
    image: e.IMAGE,
    // ADMIN_PASSWORD is the single source of truth: it feeds the container env and the REST credentials.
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
    // The game port leads: it becomes the primary port GceCompute surfaces in ComputeState.address.
    ports: [
      { port: e.GAME_PORT, protocol: 'udp' },
      { port: e.RCON_PORT, protocol: 'tcp' },
      { port: e.REST_PORT, protocol: 'tcp' },
    ],
    volumes: [{ name: 'data', mountPath: '/palworld' }], // the container's data dir (mounted off the data disk)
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
    bucket: e.GCS_BUCKET,
    compute: {
      project: e.GCP_PROJECT,
      zone: e.GCP_ZONE,
      machineType: e.MACHINE_TYPE,
      dataDiskSizeGb: e.DATA_DISK_GB,
      networkTag: e.NETWORK_TAG,
    },
    game: { restPort: e.REST_PORT, adminPassword: e.ADMIN_PASSWORD },
  };
}
