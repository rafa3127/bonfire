#!/usr/bin/env node
// astroneer-gce-agent — the in-VM idle-watch plane (ADR 0010 D1) for Astroneer (ADR 0019 D3): the
// structural twin of palworld-gce-agent, differing ONLY in the game wiring — AstroneerServer over the
// single-client TCP console (connect-per-command, ADR 0017 D2) on loopback, where Palworld's agent
// speaks the localhost REST. Runs INSIDE the game VM as a tiny self-timed service, reuses the EXACT
// domain (WatchEngine/reduce), and on sustained inactivity performs a clean rest: save -> graceful
// shutdown -> stop its own VM. The data disk persists, so idle cost falls to disk-only and a
// re-kindle is a fast power-on. (In practice the dousing ends in the domain's forced-powerOff
// fallback: the image's sidecar keeps the container alive after the game exits — ADR 0019's recorded
// consequence, harmless because the save already ran.)
//
// It cannot hibernate itself (export needs the VM stopped + a reader worker — ADR 0009/0010 D2), so its
// SelfCompute only observes and stops this instance; hibernate stays an external action.

import type { CommunicationPort, ComputeHandle, ComputeSpec } from '@bonfire/core';
import { ConsoleComms } from '@bonfire/comms-console';
import { AnnounceOnLit, DiscordNotifier } from '@bonfire/comms-discord';
import { GceCompute, SelfCompute, fetchExternalIp, fetchSelfIdentity, type FetchLike } from '@bonfire/compute-gce';
import { AstroneerServer } from '@bonfire/game-astroneer';
import { GcsHeartbeat } from '@bonfire/heartbeat-gcs';
import { WatchEngine } from '@bonfire/runtime';
import { loadConfig } from './config.js';
import { runAgent, type HeartbeatWiring } from './run-agent.js';

const LOCALHOST = '127.0.0.1';

// Adapt the global fetch to the minimal shape fetchSelfIdentity needs (a Response already has ok/status/text).
const metadataFetch: FetchLike = (url, init) => fetch(url, { headers: init.headers });

async function main(): Promise<void> {
  const config = loadConfig(process.env);

  // Comms: console logging, optionally decorated to post "ready to join" on the first
  // KINDLING -> LIT (ADR 0018 D1 — the agent knows readiness first-hand, so the front door no
  // longer polls the heartbeat for it). The join address is resolved lazily, INSIDE the callback:
  // the external IP is read from the metadata server at announce time, not at boot.
  let comms: CommunicationPort = new ConsoleComms();
  if (config.announce !== undefined) {
    const notifier = new DiscordNotifier({ webhookUrl: config.announce.webhookUrl });
    const { gamePort } = config.announce;
    comms = new AnnounceOnLit(comms, {
      post: (content) => notifier.post(content),
      joinAddress: async () => `${await fetchExternalIp(metadataFetch)}:${gamePort}`,
    });
    process.stdout.write('agent: will announce readiness to the channel webhook on first Lit\n');
  }

  // 1. Identify the VM we are running on, so we can later stop exactly this instance.
  const identity = await fetchSelfIdentity(metadataFetch);
  const self: ComputeHandle = { id: identity.instanceName };
  process.stdout.write(`agent: watching '${identity.instanceName}' in ${identity.zone} (project ${identity.project})\n`);

  // 2. Ports: watch the LOCAL Astroneer server through its TCP console; compute can only observe +
  //    stop this instance. The console never rides the network: it stays closed at the VPC layer
  //    (ADR 0019 D3) and the agent reaches it over loopback (ADR 0011's stance).
  const compute = new SelfCompute(new GceCompute({ project: identity.project, zone: identity.zone }), self);
  const game = new AstroneerServer({
    host: LOCALHOST,
    consolePort: config.game.consolePort,
    consolePassword: config.game.consolePassword,
  });

  // The spec is nominal here: provision/powerOn are no-ops, and observation reads the live server, not
  // the spec. Only the instance name (the handle) matters for the eventual self-stop.
  const spec: ComputeSpec = { name: identity.instanceName, image: 'in-vm-self', env: {}, ports: [], volumes: [] };
  const engine = new WatchEngine({ compute, game, comms }, config.session, spec);

  // 3. Optional heartbeat: when a bucket is configured, publish player status each poll (ADR 0013 D5)
  //    so the watchdog + Discord can see liveness/roster without reaching the loopback-only console. The
  //    agent's ADC (the VM service account) authenticates the write. Keyed by the instance name.
  let heartbeat: HeartbeatWiring | undefined;
  if (config.heartbeat !== undefined) {
    const publisher = new GcsHeartbeat(config.heartbeat.bucket, { prefix: config.heartbeat.prefix });
    heartbeat = { publisher, game, serverId: identity.instanceName };
    process.stdout.write(`agent: publishing heartbeat to gs://${config.heartbeat.bucket}/${config.heartbeat.prefix}\n`);
  }

  // 4. Watch the live server and, on sustained inactivity, save + stop this VM (the orchestration is
  //    factored into runAgent so it is testable with fakes). This call may not resolve — the OS kills
  //    us as the instance powers off.
  await runAgent(engine, compute, self, {
    pollIntervalMs: config.pollIntervalMs,
    ...(heartbeat !== undefined ? { heartbeat } : {}),
  });
  process.stdout.write(`agent: ${engine.currentState.tag} -> VM '${self.id}' stopping\n`);
}

await main();
