#!/usr/bin/env node
// palworld-discord-gce — the Discord front door's CLOUD host (ADR 0014): a Cloud Run webhook service
// receiving Discord interactions (Ed25519-verified), mapping them through the comms-discord adapter
// onto the GCE slice — GceCompute + GcsArchive + the agent-published GCS heartbeat. Hibernate is COLD
// here (ADR 0014 D4): the game REST is firewalled and the in-VM agent takes no commands, so archiving
// trusts the autosave. No domain logic lives here; only wiring.
//
// Import discipline (ADR 0016 D3): Discord's 3s ack deadline races the scale-to-zero cold start, and
// statically importing the GCP SDKs dominated that boot (~3s of ~5s at 1 vCPU) — so ONLY the ack
// path loads statically (config, Ed25519, the HTTP server; all light) and the adapter composition
// loads behind a memoized dynamic import on the first command, after the DEFERRED ack, inside
// Discord's 15-minute follow-up window.

import { pino } from 'pino';
import {
  CommandHandler,
  DiscordNotifier,
  InMemoryOperationsGate,
  publicKeyFromHex,
  type ParsedCommand,
} from '@bonfire/comms-discord';
import type { ArchivePort, ComputePort, GameServerPort } from '@bonfire/core';
import type { HeartbeatReader } from '@bonfire/heartbeat';
import { loadConfig } from './config.js';
import { editOriginal } from './followup.js';
import { createDiscordServer } from './server.js';
import { watchReadiness } from './ready-watch.js';

const config = loadConfig(process.env);
const log = pino({ level: process.env['LOG_LEVEL'] ?? 'info' });

// One gate for the process lifetime (ADR 0016 D1): the saga a command starts must be visible to
// every LATER command on this instance, so it cannot live inside the per-command handler.
const operations = new InMemoryOperationsGate();

const notifier =
  config.discord.channelWebhookUrl === undefined
    ? undefined
    : new DiscordNotifier({ webhookUrl: config.discord.channelWebhookUrl });

interface Composition {
  readonly compute: ComputePort;
  readonly archive: ArchivePort;
  readonly heartbeat: HeartbeatReader;
  readonly gameFor: (host: string) => GameServerPort;
}

// Memoized: the SDK load happens once, on the first command after a cold start. A failed load stays
// memoized on purpose — module resolution is deterministic, retrying cannot heal it.
let composing: Promise<Composition> | undefined;
function composition(): Promise<Composition> {
  return (composing ??= (async () => {
    const [gce, gcs, hb, pal] = await Promise.all([
      import('@bonfire/compute-gce'),
      import('@bonfire/archive-gcs'),
      import('@bonfire/heartbeat-gcs'),
      import('@bonfire/game-palworld'),
    ]);
    return {
      compute: new gce.GceCompute(config.compute),
      archive: new gcs.GcsArchive(config.bucket),
      heartbeat: new hb.GcsHeartbeat(config.heartbeat.bucket, { prefix: config.heartbeat.prefix }),
      gameFor: (host: string): GameServerPort =>
        new pal.PalworldServer({
          baseUrl: `http://${host}:${config.game.restPort}`,
          adminPassword: config.game.adminPassword,
        }),
    };
  })());
}

// Intents that (may) start a boot — their eventual readiness goes out-of-band via the channel
// webhook (ADR 0012 D6), watched in-process (the instance keeps its CPU — ADR 0014 D3).
const BOOT_INTENTS = new Set(['Light', 'Kindle', 'Wake']);

// Readiness = the agent-published heartbeat says online (ADR 0012 D5.1) — the ONLY signal reachable
// from outside the VM: the game REST is firewalled to loopback, so probing it from here is blind by
// construction (found live: it "timed out" against a healthy server). FRESH heartbeats only: a stale
// object from the PREVIOUS server said online:true, satisfied the watcher's first probe, and
// silenced every readiness announcement (also found live — the publisher writes every ~30s, so
// anything older than a few misses is a ghost).
const HEARTBEAT_FRESH_MS = 90_000;
const gameUp = async (): Promise<boolean> => {
  const { heartbeat } = await composition();
  const record = await heartbeat.read(config.spec.name);
  if (record === null || !record.heartbeat.online) return false;
  return Date.now() - record.publishedAt.getTime() < HEARTBEAT_FRESH_MS;
};

// One watcher at a time: boot intents can arrive back-to-back (retries, several players), and
// stacked watchers post duplicate/misleading outcomes (found live).
let watchInFlight = false;

async function handleCommand(
  parsed: ParsedCommand,
  ctx: { authorized: boolean },
  reply: (content: string) => Promise<void>,
): Promise<void> {
  const { compute, archive, heartbeat, gameFor } = await composition();
  const handler = new CommandHandler(
    { compute, archive, gameAt: gameFor, heartbeat, reply, operations },
    {
      spec: config.spec,
      archiveId: config.spec.name,
      graceSeconds: config.graceSeconds,
      hibernateMode: 'cold', // ADR 0014 D4
    },
  );
  // `started` gates the watcher: a failed/declined boot intent started nothing worth watching.
  const started = await handler.handle(parsed, ctx);

  if (started && notifier !== undefined && BOOT_INTENTS.has(parsed.intent.tag) && !watchInFlight) {
    watchInFlight = true;
    log.info(`watching game readiness after ${parsed.intent.tag}`);
    void watchReadiness(
      { compute, isReady: gameUp, post: (content) => notifier.post(content) },
      { id: config.spec.name },
      { addressWaitMs: config.addressWaitMs, ...config.readiness },
    )
      .catch((err: unknown) => log.error({ err }, 'readiness announce failed'))
      .finally(() => {
        watchInFlight = false;
      });
  }
}

const server = createDiscordServer({
  publicKey: publicKeyFromHex(config.discord.publicKeyHex),
  channelId: config.discord.channelId,
  handleCommand,
  editOriginal: editOriginal(config.discord.appId),
  log,
});

server.listen(config.port, () => {
  log.info(
    `discord front door listening on :${config.port} (project ${config.compute.project}, zone ${config.compute.zone}, instance '${config.spec.name}', announcements ${String(notifier !== undefined)})`,
  );
});
