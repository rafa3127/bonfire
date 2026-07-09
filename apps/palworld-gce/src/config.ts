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
  // In-VM idle-watch agent image (ADR 0011). Optional: when unset, the VM runs the game only (no
  // auto-rest); when set, the startup script also launches the agent sidecar.
  AGENT_IMAGE: z.string().optional(),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(30_000), // agent watch cadence
  VM_SERVICE_ACCOUNT: z.string().optional(), // least-privilege SA the VM (and its agent's ADC) runs as
  // Full id of the self-stop role; with VM_SERVICE_ACCOUNT set, provision binds it per-instance so
  // the agent can stop its own VM (instance IAM dies with the instance — no more manual runbook step).
  VM_SELF_STOP_ROLE: z.string().optional(),
  // Where the agent publishes its player-status heartbeat (ADR 0013 D5). Optional, but without it the
  // watchdog's leak signal and the Discord front door's /status have nothing to read.
  HEARTBEAT_BUCKET: z.string().min(1).optional(),
  HEARTBEAT_PREFIX: z.string().default('heartbeats/'),

  // Palworld container.
  SERVER_NAME: z.string().default('Bonfire Palworld'),
  // COMMUNITY=true adds -publiclobby: EOS lobby registration, the only path Xbox/Game-Pass clients
  // have to an internet server (direct IP is LAN-only for them — found live). Pair with
  // SERVER_PASSWORD: a community-listed server without one is open to anyone browsing the list.
  COMMUNITY: z.enum(['true', 'false']).default('true'),
  SERVER_PASSWORD: z.string().optional(),
  // Global Palbox (the image maps these to bAllowGlobalPalboxImport/Export): players move pals
  // between servers through their per-player global box. The game defaults both OFF; Bonfire
  // defaults both ON — its deployments are friends-group servers that want exactly this. Both
  // directions together on purpose: import alone cannot receive what no server let anyone export.
  ALLOW_GLOBAL_PALBOX_IMPORT: z.enum(['true', 'false']).default('true'),
  ALLOW_GLOBAL_PALBOX_EXPORT: z.enum(['true', 'false']).default('true'),
  IMAGE: z.string().default('thijsvanloef/palworld-server-docker:latest'),
  INSTANCE_NAME: z.string().default('palworld'), // GCE VM name + the archive id
  PLAYERS: z.coerce.number().int().positive().default(16),
  GAME_PORT: z.coerce.number().int().positive().default(8211),
  // The query port is part of the game's public surface (found live, like the GCP rule already
  // records): the crossplay join negotiation dies without it. Declared in the spec so the host
  // firewall derives from the same place, and forwarded to the container so arg and firewall
  // cannot diverge.
  QUERY_PORT: z.coerce.number().int().positive().default(27015),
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
  // Passed straight to GceCompute -> the VM startup script (ADR 0011 D1). agentImage undefined => no
  // sidecar. agentEnv uses the agent's own env-var names so its zod schema reads them in-VM.
  agentImage?: string;
  agentEnv?: Record<string, string>;
  serviceAccountEmail?: string; // least-privilege SA the VM runs as (ADR 0011 D2)
  selfStopRoleId?: string; // provision binds it per-instance (self-stop, ADR 0011 D2)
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
      COMMUNITY: e.COMMUNITY,
      ...(e.SERVER_PASSWORD !== undefined ? { SERVER_PASSWORD: e.SERVER_PASSWORD } : {}),
      ALLOW_GLOBAL_PALBOX_IMPORT: e.ALLOW_GLOBAL_PALBOX_IMPORT,
      ALLOW_GLOBAL_PALBOX_EXPORT: e.ALLOW_GLOBAL_PALBOX_EXPORT,
      RCON_ENABLED: 'true',
      RCON_PORT: String(e.RCON_PORT),
      REST_API_ENABLED: 'true',
      REST_API_PORT: String(e.REST_PORT),
      QUERY_PORT: String(e.QUERY_PORT),
    },
    // The game port leads: it becomes the primary port GceCompute surfaces in ComputeState.address.
    ports: [
      { port: e.GAME_PORT, protocol: 'udp' },
      { port: e.QUERY_PORT, protocol: 'udp' },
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

  // The agent reads these (its own env-var names) from the sidecar env-file in the VM. ADMIN_PASSWORD
  // lets it call the local REST API; the rest mirror the session tuning so the in-VM rest decision
  // matches this composition root's.
  const agentEnv: Record<string, string> = {
    ADMIN_PASSWORD: e.ADMIN_PASSWORD,
    REST_PORT: String(e.REST_PORT),
    POLL_INTERVAL_MS: String(e.POLL_INTERVAL_MS),
    EMBER_GRACE_MS: String(e.EMBER_GRACE_MS),
    KINDLE_TIMEOUT_MS: String(e.KINDLE_TIMEOUT_MS),
    DOUSING_TIMEOUT_MS: String(e.DOUSING_TIMEOUT_MS),
    UNREACHABLE_GRACE_MS: String(e.UNREACHABLE_GRACE_MS),
    GRACE_SECONDS: String(e.GRACE_SECONDS),
    // Without this the agent runs but never publishes — and the watchdog's leak signal plus the
    // Discord /status stay blind (ADR 0013 D5).
    ...(e.HEARTBEAT_BUCKET !== undefined
      ? { HEARTBEAT_BUCKET: e.HEARTBEAT_BUCKET, HEARTBEAT_PREFIX: e.HEARTBEAT_PREFIX }
      : {}),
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
      ...(e.AGENT_IMAGE !== undefined ? { agentImage: e.AGENT_IMAGE } : {}),
      agentEnv,
      ...(e.VM_SERVICE_ACCOUNT !== undefined ? { serviceAccountEmail: e.VM_SERVICE_ACCOUNT } : {}),
      ...(e.VM_SELF_STOP_ROLE !== undefined ? { selfStopRoleId: e.VM_SELF_STOP_ROLE } : {}),
    },
    game: { restPort: e.REST_PORT, adminPassword: e.ADMIN_PASSWORD },
  };
}
