#!/usr/bin/env node
// palworld-discord-gce — the Discord front door's CLOUD host (ADR 0014): a Cloud Run webhook service
// receiving Discord interactions (Ed25519-verified), mapping them through the comms-discord adapter
// onto the GCE slice — GceCompute + GcsArchive + the agent-published GCS heartbeat. Hibernate is COLD
// here (ADR 0014 D4): the game REST is firewalled and the in-VM agent takes no commands, so archiving
// trusts the autosave. No domain logic lives here; only wiring.
//
// Request-shaped (ADR 0018): readiness is announced by the in-VM agent on its own first LIT (D1 — the
// channel webhook URL only flows through agentEnv now, this host posts nothing out-of-band), and the
// deferred command work leaves as a fire-and-forget POST to our own /work (D2), so request-based
// billing (D3) charges the minutes a use-case actually runs instead of hours of warm instance.
//
// Import discipline (ADR 0016 D3): Discord's 3s ack deadline races the scale-to-zero cold start, and
// statically importing the GCP SDKs dominated that boot (~3s of ~5s at 1 vCPU) — so ONLY the ack
// path loads statically (config, Ed25519, the HTTP server; all light) and the adapter composition
// loads behind a memoized dynamic import on the first /work request, which has no Discord deadline.
// google-auth-library follows the same discipline: it is only ever needed by /work.

import { pino } from 'pino';
import {
  CommandHandler,
  InMemoryOperationsGate,
  publicKeyFromHex,
  type ParsedCommand,
} from '@bonfire/comms-discord';
import type { ArchivePort, ComputePort, GameServerPort } from '@bonfire/core';
import type { HeartbeatReader } from '@bonfire/heartbeat';
import { loadConfig } from './config.js';
import { editOriginal } from './followup.js';
import { createDiscordServer } from './server.js';
import { createWorkAuthorizer, createWorkDispatcher, type IdTokenVerifier } from './work.js';

const config = loadConfig(process.env);
const log = pino({ level: process.env['LOG_LEVEL'] ?? 'info' });

// One gate for the process lifetime (ADR 0016 D1): the saga a command starts must be visible to
// every LATER command on this instance. The ADR 0018 D2 split does not disturb it — max-instances
// stays 1, so the ack request and the /work request it fires land on this same process.
const operations = new InMemoryOperationsGate();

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
  await handler.handle(parsed, ctx);
}

// The work leg (ADR 0018 D2), wired only in the cloud (SELF_URL + WORK_INVOKER_SA set). The OIDC
// verifier loads lazily with the same ADR 0016 D3 discipline as the SDKs: /work's caller is
// ourselves, with no 3s deadline, so google-auth-library must not weigh on the ack path's boot.
let verifierLoading: Promise<IdTokenVerifier> | undefined;
const lazyVerifier: IdTokenVerifier = {
  verifyIdToken: (options) => {
    verifierLoading ??= import('google-auth-library').then((m) => new m.OAuth2Client());
    return verifierLoading.then((verifier) => verifier.verifyIdToken(options));
  },
};
const work =
  config.work === undefined
    ? undefined
    : {
        dispatch: createWorkDispatcher({ selfUrl: config.work.selfUrl, log }),
        authorize: createWorkAuthorizer({
          verifier: lazyVerifier,
          audience: config.work.selfUrl,
          invokerSa: config.work.invokerSa,
        }),
      };

const server = createDiscordServer({
  publicKey: publicKeyFromHex(config.discord.publicKeyHex),
  channelId: config.discord.channelId,
  handleCommand,
  editOriginal: editOriginal(config.discord.appId),
  work,
  log,
});

server.listen(config.port, () => {
  log.info(
    `discord front door listening on :${config.port} (project ${config.compute.project}, zone ${config.compute.zone}, instance '${config.spec.name}', work ${config.work === undefined ? 'in-process' : `self-request -> ${config.work.selfUrl}`})`,
  );
});
