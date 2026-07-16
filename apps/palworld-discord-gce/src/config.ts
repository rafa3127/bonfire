// Env parsing for the cloud Discord front door (ADR 0014). The GCP/spec half mirrors palworld-gce
// (same slice, different entry point); the Discord half carries the webhook-host essentials: the
// application public key (Ed25519 verification), the app id (to PATCH the interaction's @original),
// and the optional channel routing the local proof already had. No bot token here — a webhook host
// never opens a gateway session (registration has its own script and env).

import { z } from 'zod';
import type { ComputeSpec } from '@bonfire/core';

const EnvSchema = z.object({
  // Discord application (webhook host).
  DISCORD_PUBLIC_KEY: z.string().min(1, 'DISCORD_PUBLIC_KEY is required'),
  DISCORD_APP_ID: z.string().min(1, 'DISCORD_APP_ID is required'),
  // The ready announcement moved into the in-VM agent (ADR 0018 D1): this host no longer posts to
  // the channel webhook itself — the URL survives only to be forwarded into agentEnv below.
  DISCORD_CHANNEL_WEBHOOK_URL: z.string().url().optional(),
  DISCORD_CHANNEL_ID: z.string().optional(), // single-entry channel -> server routing (unset = any channel)

  // The self-addressed work leg (ADR 0018 D2): the service's own public URL (POST /work target AND
  // the OIDC token audience) and the runtime SA email whose tokens /work accepts. Both-or-neither:
  // unset (local/smoke runs) keeps the deferred work in-process, the pre-0018 shape.
  SELF_URL: z.string().url().optional(),
  WORK_INVOKER_SA: z.string().email().optional(),

  // GCP target (mirrors palworld-gce so one platform .env feeds both).
  ADMIN_PASSWORD: z.string().min(1, 'ADMIN_PASSWORD is required'),
  GCP_PROJECT: z.string().min(1, 'GCP_PROJECT is required'),
  GCS_BUCKET: z.string().min(1, 'GCS_BUCKET is required'),
  GCP_ZONE: z.string().default('us-central1-a'),
  MACHINE_TYPE: z.string().default('e2-standard-4'),
  DATA_DISK_GB: z.coerce.number().int().positive().default(30),
  NETWORK_TAG: z.string().default('bonfire-game'),
  AGENT_IMAGE: z.string().optional(),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),
  VM_SERVICE_ACCOUNT: z.string().optional(),
  // Full id of the self-stop role; with VM_SERVICE_ACCOUNT set, provision binds it per-instance so
  // the agent can stop its own VM (instance IAM dies with the instance — no more manual runbook step).
  VM_SELF_STOP_ROLE: z.string().optional(),

  // The heartbeat is REQUIRED here (unlike palworld-gce): with the game REST firewalled, it is the
  // ONLY source /bonfire status and /bonfire who have (ADR 0012 D5.1).
  HEARTBEAT_BUCKET: z.string().min(1, 'HEARTBEAT_BUCKET is required'),
  HEARTBEAT_PREFIX: z.string().default('heartbeats/'),

  // Palworld container (identical to palworld-gce).
  SERVER_NAME: z.string().default('Bonfire Palworld'),
  // COMMUNITY=true adds -publiclobby: the server registers with the EOS lobby, which is the ONLY path
  // Xbox/Game-Pass clients have to an internet server (found live: direct IP is LAN-only for them —
  // the cloud server timed out with zero UDP arriving). The public listing is why SERVER_PASSWORD
  // matters: without one, anyone browsing the community list can join.
  COMMUNITY: z.enum(['true', 'false']).default('true'),
  SERVER_PASSWORD: z.string().optional(),
  // Global Palbox (the image maps these to bAllowGlobalPalboxImport/Export): players move pals
  // between servers through their per-player global box. The game defaults both OFF; Bonfire
  // defaults both ON — its deployments are friends-group servers that want exactly this. Both
  // directions together on purpose: import alone cannot receive what no server let anyone export.
  ALLOW_GLOBAL_PALBOX_IMPORT: z.enum(['true', 'false']).default('true'),
  ALLOW_GLOBAL_PALBOX_EXPORT: z.enum(['true', 'false']).default('true'),
  IMAGE: z.string().default('thijsvanloef/palworld-server-docker:latest'),
  INSTANCE_NAME: z.string().default('palworld'), // GCE VM name + the archive id + the heartbeat key
  PLAYERS: z.coerce.number().int().positive().default(16),
  GAME_PORT: z.coerce.number().int().positive().default(8211),
  // The query port is part of the game's public surface (found live, like the GCP rule already
  // records): the crossplay join negotiation dies without it. Declared in the spec so the host
  // firewall derives from the same place, and forwarded to the container so arg and firewall
  // cannot diverge.
  QUERY_PORT: z.coerce.number().int().positive().default(27015),
  RCON_PORT: z.coerce.number().int().positive().default(25575),
  REST_PORT: z.coerce.number().int().positive().default(8212),

  // Session tuning forwarded to the in-VM agent + the local bounds this host itself needs.
  EMBER_GRACE_MS: z.coerce.number().int().positive().default(600_000),
  KINDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(900_000), // also bounds the address wait
  DOUSING_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  UNREACHABLE_GRACE_MS: z.coerce.number().int().positive().default(120_000),
  GRACE_SECONDS: z.coerce.number().int().nonnegative().default(30),

  PORT: z.coerce.number().int().positive().default(8080), // Cloud Run injects PORT
}).superRefine((e, ctx) => {
  // Half a work leg is a misconfiguration, not a mode: a SELF_URL without the SA to verify against
  // (or vice versa) would either dispatch into a 404 or gate /work on nothing.
  if ((e.SELF_URL === undefined) !== (e.WORK_INVOKER_SA === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'SELF_URL and WORK_INVOKER_SA must be set together' });
  }
});

export interface DiscordHostConnection {
  publicKeyHex: string;
  appId: string;
  channelId: string | undefined;
}

export interface ComputeConfig {
  project: string;
  zone: string;
  machineType: string;
  dataDiskSizeGb: number;
  networkTag: string;
  agentImage?: string;
  agentEnv?: Record<string, string>;
  serviceAccountEmail?: string;
  selfStopRoleId?: string;
}

export interface AppConfig {
  discord: DiscordHostConnection;
  spec: ComputeSpec;
  compute: ComputeConfig;
  bucket: string;
  heartbeat: { bucket: string; prefix: string };
  game: { restPort: number; gamePort: number; adminPassword: string };
  graceSeconds: number;
  work?: { selfUrl: string; invokerSa: string }; // the self-addressed work leg (ADR 0018 D2); unset = in-process
  port: number;
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const e = EnvSchema.parse(env);

  const spec: ComputeSpec = {
    name: e.INSTANCE_NAME,
    image: e.IMAGE,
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
    volumes: [{ name: 'data', mountPath: '/palworld' }],
  };

  // The agent sidecar's env (its own var names, delivered via the base64 env-file). The heartbeat
  // wiring is unconditional: this host cannot serve /status without it (ADR 0012 D5.1).
  const agentEnv: Record<string, string> = {
    ADMIN_PASSWORD: e.ADMIN_PASSWORD,
    REST_PORT: String(e.REST_PORT),
    POLL_INTERVAL_MS: String(e.POLL_INTERVAL_MS),
    EMBER_GRACE_MS: String(e.EMBER_GRACE_MS),
    KINDLE_TIMEOUT_MS: String(e.KINDLE_TIMEOUT_MS),
    DOUSING_TIMEOUT_MS: String(e.DOUSING_TIMEOUT_MS),
    UNREACHABLE_GRACE_MS: String(e.UNREACHABLE_GRACE_MS),
    GRACE_SECONDS: String(e.GRACE_SECONDS),
    HEARTBEAT_BUCKET: e.HEARTBEAT_BUCKET,
    HEARTBEAT_PREFIX: e.HEARTBEAT_PREFIX,
    // The ready announcement is the agent's now (ADR 0018 D1): it posts "ready to join" on its own
    // first KINDLING -> LIT, at <external IP from the VM metadata server>:<GAME_PORT>. The webhook
    // token riding the instance metadata is the ADR's accepted secret surface (same exposure class
    // as ADMIN_PASSWORD above). GAME_PORT goes unconditionally — it is just the public join port.
    GAME_PORT: String(e.GAME_PORT),
    ...(e.DISCORD_CHANNEL_WEBHOOK_URL !== undefined
      ? { DISCORD_CHANNEL_WEBHOOK_URL: e.DISCORD_CHANNEL_WEBHOOK_URL }
      : {}),
  };

  return {
    discord: {
      publicKeyHex: e.DISCORD_PUBLIC_KEY,
      appId: e.DISCORD_APP_ID,
      channelId: e.DISCORD_CHANNEL_ID,
    },
    spec,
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
    bucket: e.GCS_BUCKET,
    heartbeat: { bucket: e.HEARTBEAT_BUCKET, prefix: e.HEARTBEAT_PREFIX },
    game: { restPort: e.REST_PORT, gamePort: e.GAME_PORT, adminPassword: e.ADMIN_PASSWORD },
    graceSeconds: e.GRACE_SECONDS,
    // Trailing slash normalized away: the dispatcher builds `${selfUrl}/work` and the token audience
    // must equal the service URL byte-for-byte.
    ...(e.SELF_URL !== undefined && e.WORK_INVOKER_SA !== undefined
      ? { work: { selfUrl: e.SELF_URL.replace(/\/+$/, ''), invokerSa: e.WORK_INVOKER_SA } }
      : {}),
    port: e.PORT,
  };
}
