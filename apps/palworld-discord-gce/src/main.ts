#!/usr/bin/env node
// palworld-discord-gce — the Discord front door's CLOUD host (ADR 0014): a Cloud Run webhook service
// receiving Discord interactions (Ed25519-verified), mapping them through the comms-discord adapter
// onto the GCE slice — GceCompute + GcsArchive + the agent-published GCS heartbeat. Hibernate is COLD
// here (ADR 0014 D4): the game REST is firewalled and the in-VM agent takes no commands, so archiving
// trusts the autosave. No domain logic lives here; only wiring.

import { pino } from 'pino';
import {
  CommandHandler,
  DiscordNotifier,
  publicKeyFromHex,
  type ParsedCommand,
} from '@bonfire/comms-discord';
import { GceCompute } from '@bonfire/compute-gce';
import { GcsArchive } from '@bonfire/archive-gcs';
import { GcsHeartbeat } from '@bonfire/heartbeat-gcs';
import { PalworldServer } from '@bonfire/game-palworld';
import type { GameServerPort } from '@bonfire/core';
import { loadConfig } from './config.js';
import { editOriginal } from './followup.js';
import { createDiscordServer } from './server.js';
import { watchReadiness } from './ready-watch.js';

const config = loadConfig(process.env);
const log = pino({ level: process.env['LOG_LEVEL'] ?? 'info' });

const compute = new GceCompute(config.compute);
const archive = new GcsArchive(config.bucket);
const heartbeat = new GcsHeartbeat(config.heartbeat.bucket, { prefix: config.heartbeat.prefix });
const gameFor = (host: string): GameServerPort =>
  new PalworldServer({
    baseUrl: `http://${host}:${config.game.restPort}`,
    adminPassword: config.game.adminPassword,
  });
const notifier =
  config.discord.channelWebhookUrl === undefined
    ? undefined
    : new DiscordNotifier({ webhookUrl: config.discord.channelWebhookUrl });

// Intents that (may) start a boot — their eventual readiness goes out-of-band via the channel
// webhook (ADR 0012 D6), watched in-process (the instance keeps its CPU — ADR 0014 D3).
const BOOT_INTENTS = new Set(['Light', 'Kindle', 'Wake']);

async function handleCommand(
  parsed: ParsedCommand,
  ctx: { authorized: boolean },
  reply: (content: string) => Promise<void>,
): Promise<void> {
  const handler = new CommandHandler(
    { compute, archive, gameAt: gameFor, heartbeat, reply },
    {
      spec: config.spec,
      archiveId: config.spec.name,
      graceSeconds: config.graceSeconds,
      hibernateMode: 'cold', // ADR 0014 D4
    },
  );
  await handler.handle(parsed, ctx);

  if (notifier !== undefined && BOOT_INTENTS.has(parsed.intent.tag)) {
    log.info(`watching game readiness after ${parsed.intent.tag}`);
    void watchReadiness(
      { compute, gameAt: gameFor, post: (content) => notifier.post(content) },
      { id: config.spec.name },
      { addressWaitMs: config.addressWaitMs, ...config.readiness },
    ).catch((err: unknown) => log.error({ err }, 'readiness announce failed'));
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
