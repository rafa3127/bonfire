#!/usr/bin/env node
// palworld-gce-agent — the in-VM idle-watch plane (ADR 0010 D1). Runs INSIDE the game VM as a tiny
// self-timed service. It reuses the EXACT domain (WatchEngine/reduce) as palworld-local, pointed at the
// LOCAL server, and on sustained inactivity performs a clean rest: save -> graceful shutdown -> stop its
// own VM. The data disk persists, so idle cost falls to disk-only and a re-kindle is a fast power-on.
//
// It cannot hibernate itself (export needs the VM stopped + a reader worker — ADR 0009/0010 D2), so its
// SelfCompute only observes and stops this instance; hibernate stays an external action.

import type { ComputeHandle, ComputeSpec, SessionState } from '@bonfire/core';
import { ConsoleComms } from '@bonfire/comms-console';
import { GceCompute, SelfCompute, fetchSelfIdentity, type FetchLike } from '@bonfire/compute-gce';
import { PalworldServer } from '@bonfire/game-palworld';
import { runWatch, WatchEngine } from '@bonfire/runtime';
import { loadConfig } from './config.js';

const LOCALHOST = '127.0.0.1';

// The agent keeps watching while the session is live; once the domain decides to rest it enters Dousing
// (after issuing — and awaiting — SaveAndShutdown) or, on a forced path, Dark. Either way we stop.
function isWatching(tag: SessionState['tag']): boolean {
  return tag === 'Kindling' || tag === 'Lit' || tag === 'Embers';
}

// Adapt the global fetch to the minimal shape fetchSelfIdentity needs (a Response already has ok/status/text).
const metadataFetch: FetchLike = (url, init) => fetch(url, { headers: init.headers });

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const comms = new ConsoleComms();

  // 1. Identify the VM we are running on, so we can later stop exactly this instance.
  const identity = await fetchSelfIdentity(metadataFetch);
  const self: ComputeHandle = { id: identity.instanceName };
  process.stdout.write(`agent: watching '${identity.instanceName}' in ${identity.zone} (project ${identity.project})\n`);

  // 2. Ports: watch the LOCAL Palworld server; compute can only observe + stop this instance.
  const compute = new SelfCompute(new GceCompute({ project: identity.project, zone: identity.zone }), self);
  const game = new PalworldServer({
    baseUrl: `http://${LOCALHOST}:${config.game.restPort}`,
    adminPassword: config.game.adminPassword,
  });

  // The spec is nominal here: provision/powerOn are no-ops, and observation reads the live server, not
  // the spec. Only the instance name (the handle) matters for the eventual self-stop.
  const spec: ComputeSpec = { name: identity.instanceName, image: 'in-vm-self', env: {}, ports: [], volumes: [] };
  const engine = new WatchEngine({ compute, game, comms }, config.session, spec);

  // 3. Adopt the already-running self (no-op provision/powerOn) -> Kindling -> first poll sees the live
  //    server -> Lit, then watch for inactivity.
  await engine.dispatch({ tag: 'Kindle', at: new Date() });

  // 4. Watch until the domain rests. By the time a poll yields a non-watching state, the world has been
  //    saved (SaveAndShutdown is awaited inside the poll that enters Dousing).
  await runWatch(engine, {
    pollIntervalMs: config.pollIntervalMs,
    shouldContinue: () => isWatching(engine.currentState.tag),
  });

  // 5. Stop our own VM. Idempotent: a forced-unreachable path may have already stopped it via the engine;
  //    if so this is a no-op. This call may not resolve — the OS kills us as the instance powers off.
  process.stdout.write(`agent: ${engine.currentState.tag} -> stopping VM '${self.id}'\n`);
  await compute.powerOff(self);
}

await main();
