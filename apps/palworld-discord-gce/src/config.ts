// Env parsing for the cloud Discord front door (ADR 0014). The GCP/spec half mirrors palworld-gce
// (same slice, different entry point); the Discord half carries the webhook-host essentials: the
// application public key (Ed25519 verification), the app id (to PATCH the interaction's @original),
// and the optional channel routing the local proof already had. No bot token here — a webhook host
// never opens a gateway session (registration has its own script and env).
//
// Multi-game since ADR 0019 D1: one Discord application has ONE interactions endpoint, so this host
// serves every game of the deployment and routes by channel. The config therefore yields per-game
// wirings — spec, archive/instance id (= heartbeat key), per-game agent env/image, per-game control
// channel — with the existing single-game env surface unrenamed as the first game (Palworld) and the
// second game (Astroneer) as an optional mirrored ASTRONEER_* group. A symmetric games-as-JSON
// refactor is deferred until a third game earns it (the ADR's recorded stance).

import { z } from 'zod';
import type { ComputeSpec } from '@bonfire/core';

// Every required-when-present member of the ASTRONEER_* group (the work? all-or-none pattern,
// widened: setting ANY group var demands the ones with no sane default).
const ASTRONEER_REQUIRED = [
  'ASTRONEER_CHANNEL_ID', // routing is per-channel; a second game with no channel is unreachable
  'ASTRONEER_OWNER_NAME',
  'ASTRONEER_SERVER_PASSWORD',
  'ASTRONEER_CONSOLE_PASSWORD',
  'ASTRONEER_AGENT_IMAGE', // each game ships its own agent image (ADR 0019 D3)
] as const;

const EnvSchema = z.object({
  // Discord application (webhook host).
  DISCORD_PUBLIC_KEY: z.string().min(1, 'DISCORD_PUBLIC_KEY is required'),
  DISCORD_APP_ID: z.string().min(1, 'DISCORD_APP_ID is required'),
  // The ready announcement moved into the in-VM agent (ADR 0018 D1): this host no longer posts to
  // the channel webhook itself — the URL survives only to be forwarded into agentEnv below.
  DISCORD_CHANNEL_WEBHOOK_URL: z.string().url().optional(),
  DISCORD_CHANNEL_ID: z.string().optional(), // the FIRST game's channel (unset = any channel, the pre-0019 behavior)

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

  // --- Second game: Astroneer (ADR 0019 D1) — an optional mirrored env group. Everything is
  // optional at the schema layer so an all-Palworld deployment parses untouched; presence of ANY
  // member makes the required ones mandatory (superRefine below), and the defaultable ones get
  // their defaults in loadConfig (a zod .default() would make the member always-present and
  // destroy the group's absence detection).
  ASTRONEER_CHANNEL_ID: z.string().min(1).optional(),
  ASTRONEER_CHANNEL_WEBHOOK_URL: z.string().url().optional(),
  ASTRONEER_INSTANCE_NAME: z.string().min(1).optional(), // default 'astroneer': VM name + archive id + heartbeat key
  ASTRONEER_IMAGE: z.string().min(1).optional(), // default barumel/docker-astroneer-server:latest (hito 6)
  ASTRONEER_SERVER_NAME: z.string().min(1).optional(), // default 'Bonfire Astroneer'
  ASTRONEER_OWNER_NAME: z.string().min(1).optional(), // Steam name of the owner/admin (the image requires it)
  ASTRONEER_SERVER_PASSWORD: z.string().min(1).optional(), // the image refuses to start without one
  // Must MATCH the ConsolePassword persisted in the pre-seeded archive's INI (ADR 0019 D2): the
  // cloud first boot is a wake, and the game re-reads the archived value.
  ASTRONEER_CONSOLE_PASSWORD: z.string().min(1).optional(),
  ASTRONEER_GAME_PORT: z.coerce.number().int().positive().optional(), // default 8777
  // Default 1234 — pinned: the server's own INI rewrite drops an explicit ConsolePort line, so the
  // console listens on the game default regardless (hito 6, defect 1 of the console findings).
  ASTRONEER_CONSOLE_PORT: z.coerce.number().int().positive().optional(),
  ASTRONEER_AGENT_IMAGE: z.string().min(1).optional(),
  ASTRONEER_EMBER_GRACE_MS: z.coerce.number().int().positive().optional(), // default 30 min (operator request, ADR 0019 D1)
  ASTRONEER_AUTO_SAVE_INTERVAL_S: z.coerce.number().int().positive().optional(), // default 60
}).superRefine((e, ctx) => {
  // Half a work leg is a misconfiguration, not a mode: a SELF_URL without the SA to verify against
  // (or vice versa) would either dispatch into a 404 or gate /work on nothing.
  if ((e.SELF_URL === undefined) !== (e.WORK_INVOKER_SA === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'SELF_URL and WORK_INVOKER_SA must be set together' });
  }
  // Same stance for the second game's group: any ASTRONEER_* var present means the operator meant
  // to wire Astroneer, so the members with no sane default become mandatory (all-or-none).
  if (astroneerGroupPresent(e)) {
    for (const key of ASTRONEER_REQUIRED) {
      if (e[key] === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${key} is required when any ASTRONEER_* var is set` });
      }
    }
  }
});

// Group detection over the PARSED object (zod strips unknown keys), so a stray unrelated
// ASTRONEER_FOO in the process env can never half-activate the game. Shared by the schema's
// superRefine and loadConfig so requirement and construction agree by construction.
function astroneerGroupPresent(e: Record<string, unknown>): boolean {
  return Object.keys(e).some((key) => key.startsWith('ASTRONEER_') && e[key] !== undefined);
}

export interface DiscordHostConnection {
  publicKeyHex: string;
  appId: string;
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

// How the front door reaches a game's control plane on a live VM (hibernate's graceful path never
// runs here — ADR 0014 D4 — but the CommandHandler still needs a GameServerPort factory). The
// discriminant is what main.ts switches on to build the right adapter.
export type GameControl =
  | { readonly kind: 'palworld'; readonly restPort: number; readonly adminPassword: string }
  | { readonly kind: 'astroneer'; readonly consolePort: number; readonly consolePassword: string };

// One game's complete wiring (ADR 0019 D1): everything the CommandHandler composition needs, keyed
// by the channel that controls it. instanceName is the VM name AND the archive id AND the heartbeat
// key — the same identity convention every slice uses.
export interface GameWiring {
  readonly channelId: string | undefined; // undefined = any channel (the single-game wildcard)
  readonly instanceName: string;
  readonly spec: ComputeSpec;
  readonly compute: ComputeConfig; // shared GCP target + per-game agent image/env
  readonly control: GameControl;
}

export interface AppConfig {
  discord: DiscordHostConnection;
  // channel id -> wiring, for every game bound to a channel (ADR 0019 D1). Unknown channels are
  // refused by the router, exactly as before.
  games: ReadonlyMap<string, GameWiring>;
  // The first game when DISCORD_CHANNEL_ID is unset: it serves ANY channel not claimed by another
  // game — the pre-multi-game behavior, preserved so existing deployments parse and route unchanged.
  anyChannelGame: GameWiring | undefined;
  bucket: string;
  heartbeat: { bucket: string; prefix: string };
  graceSeconds: number;
  work?: { selfUrl: string; invokerSa: string }; // the self-addressed work leg (ADR 0018 D2); unset = in-process
  port: number;
}

type Env = z.infer<typeof EnvSchema>;

function sharedCompute(e: Env): Omit<ComputeConfig, 'agentImage' | 'agentEnv'> {
  return {
    project: e.GCP_PROJECT,
    zone: e.GCP_ZONE,
    machineType: e.MACHINE_TYPE,
    dataDiskSizeGb: e.DATA_DISK_GB,
    networkTag: e.NETWORK_TAG,
    ...(e.VM_SERVICE_ACCOUNT !== undefined ? { serviceAccountEmail: e.VM_SERVICE_ACCOUNT } : {}),
    ...(e.VM_SELF_STOP_ROLE !== undefined ? { selfStopRoleId: e.VM_SELF_STOP_ROLE } : {}),
  };
}

// The session tuning both agents share (their env var names are identical by design — the agents
// are structural twins). EMBER_GRACE_MS is per-game: each game has its own idle economics.
function sharedAgentEnv(e: Env): Record<string, string> {
  return {
    POLL_INTERVAL_MS: String(e.POLL_INTERVAL_MS),
    KINDLE_TIMEOUT_MS: String(e.KINDLE_TIMEOUT_MS),
    DOUSING_TIMEOUT_MS: String(e.DOUSING_TIMEOUT_MS),
    UNREACHABLE_GRACE_MS: String(e.UNREACHABLE_GRACE_MS),
    GRACE_SECONDS: String(e.GRACE_SECONDS),
    // The heartbeat wiring is unconditional: this host cannot serve /status without it (ADR 0012 D5.1).
    HEARTBEAT_BUCKET: e.HEARTBEAT_BUCKET,
    HEARTBEAT_PREFIX: e.HEARTBEAT_PREFIX,
  };
}

function palworldWiring(e: Env): GameWiring {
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

  // The agent sidecar's env (its own var names, delivered via the base64 env-file).
  const agentEnv: Record<string, string> = {
    ...sharedAgentEnv(e),
    ADMIN_PASSWORD: e.ADMIN_PASSWORD,
    REST_PORT: String(e.REST_PORT),
    EMBER_GRACE_MS: String(e.EMBER_GRACE_MS),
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
    channelId: e.DISCORD_CHANNEL_ID,
    instanceName: e.INSTANCE_NAME,
    spec,
    compute: {
      ...sharedCompute(e),
      ...(e.AGENT_IMAGE !== undefined ? { agentImage: e.AGENT_IMAGE } : {}),
      agentEnv,
    },
    control: { kind: 'palworld', restPort: e.REST_PORT, adminPassword: e.ADMIN_PASSWORD },
  };
}

// Defaults live here, not in the schema: a zod .default() would make the member always-present and
// break the group's all-or-none detection. Values mirror astroneer-local (the proven spec) and the
// ADR 0019 decisions where they differ.
function astroneerWiring(e: Env): GameWiring {
  const instanceName = e.ASTRONEER_INSTANCE_NAME ?? 'astroneer';
  const gamePort = e.ASTRONEER_GAME_PORT ?? 8777;
  const consolePort = e.ASTRONEER_CONSOLE_PORT ?? 1234;
  const emberGraceMs = e.ASTRONEER_EMBER_GRACE_MS ?? 1_800_000; // 30 min — Wine boots are slow, restarts are expensive
  // The required members are guaranteed by the superRefine; the casts-by-assertion are typed
  // through this narrow helper so a future field rename fails to compile, not at runtime.
  const required = {
    channelId: e.ASTRONEER_CHANNEL_ID as string,
    ownerName: e.ASTRONEER_OWNER_NAME as string,
    serverPassword: e.ASTRONEER_SERVER_PASSWORD as string,
    consolePassword: e.ASTRONEER_CONSOLE_PASSWORD as string,
    agentImage: e.ASTRONEER_AGENT_IMAGE as string,
  };

  const spec: ComputeSpec = {
    name: instanceName,
    image: e.ASTRONEER_IMAGE ?? 'barumel/docker-astroneer-server:latest',
    env: {
      ASTRO_SERVER_NAME: e.ASTRONEER_SERVER_NAME ?? 'Bonfire Astroneer',
      ASTRO_SERVER_OWNER_NAME: required.ownerName,
      ASTRO_SERVER_PASSWORD: required.serverPassword,
      ASTRO_SERVER_PORT: String(gamePort),
      ASTRO_SERVER_AUTO_SAVE_INTERVAL: String(e.ASTRONEER_AUTO_SAVE_INTERVAL_S ?? 60),
      // NO ASTRO_SERVER_PUBLIC_IP here, deliberately: in the cloud the image's WAN auto-resolve IS
      // the right address (a GCE VM has a real public IP), and a wrong PublicIP kills the server
      // ~60s after boot (hito 6, defect 6). The local slice sets it; the cloud must not.
      // The console pair is undocumented in the image and ignored by its initConfig (harmless);
      // the real console enablement is the ConsolePassword persisted in the pre-seeded archive's
      // INI (ADR 0019 D2). Declared anyway so the spec states the whole intended surface.
      CONSOLE_PORT: String(consolePort),
      CONSOLE_PASSWORD: required.consolePassword,
    },
    // ONLY the game UDP port: the TCP console is the control plane and stays closed at the VPC
    // layer (the agent reaches it over loopback — ADR 0011's stance, restated by ADR 0019 D3).
    ports: [{ port: gamePort, protocol: 'udp' }],
    // The whole install dir, not just Astro/Saved: the image bakes /astroneer as steam-owned and
    // its entrypoint never chowns, so a deeper mount leaves docker-created root-owned parents that
    // break SteamCMD's commit (hito 6, defect 2). Bonus: binaries persist across re-kindles.
    volumes: [{ name: 'data', mountPath: '/astroneer' }],
  };

  // The astroneer agent's env: CONSOLE_* replaces the Palworld agent's ADMIN_PASSWORD/REST_PORT —
  // its control plane is the TCP console, everything else is the shared twin surface.
  const agentEnv: Record<string, string> = {
    ...sharedAgentEnv(e),
    CONSOLE_PASSWORD: required.consolePassword,
    CONSOLE_PORT: String(consolePort),
    EMBER_GRACE_MS: String(emberGraceMs),
    GAME_PORT: String(gamePort),
    ...(e.ASTRONEER_CHANNEL_WEBHOOK_URL !== undefined
      ? { DISCORD_CHANNEL_WEBHOOK_URL: e.ASTRONEER_CHANNEL_WEBHOOK_URL }
      : {}),
  };

  return {
    channelId: required.channelId,
    instanceName,
    spec,
    compute: { ...sharedCompute(e), agentImage: required.agentImage, agentEnv },
    control: { kind: 'astroneer', consolePort, consolePassword: required.consolePassword },
  };
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const e = EnvSchema.parse(env);

  const wirings: GameWiring[] = [palworldWiring(e), ...(astroneerGroupPresent(e) ? [astroneerWiring(e)] : [])];
  const games = new Map<string, GameWiring>();
  let anyChannelGame: GameWiring | undefined;
  for (const wiring of wirings) {
    if (wiring.channelId === undefined) anyChannelGame = wiring;
    else games.set(wiring.channelId, wiring);
  }

  return {
    discord: {
      publicKeyHex: e.DISCORD_PUBLIC_KEY,
      appId: e.DISCORD_APP_ID,
    },
    games,
    anyChannelGame,
    bucket: e.GCS_BUCKET,
    heartbeat: { bucket: e.HEARTBEAT_BUCKET, prefix: e.HEARTBEAT_PREFIX },
    graceSeconds: e.GRACE_SECONDS,
    // Trailing slash normalized away: the dispatcher builds `${selfUrl}/work` and the token audience
    // must equal the service URL byte-for-byte.
    ...(e.SELF_URL !== undefined && e.WORK_INVOKER_SA !== undefined
      ? { work: { selfUrl: e.SELF_URL.replace(/\/+$/, ''), invokerSa: e.WORK_INVOKER_SA } }
      : {}),
    port: e.PORT,
  };
}
