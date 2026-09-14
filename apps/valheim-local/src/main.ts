#!/usr/bin/env node
// valheim-local — a THIN composition root + CLI for running a Valheim dedicated server on demand,
// MANUALLY. It wires exactly one real adapter (DockerCompute, the ComputePort) and exposes turn-it-
// on / turn-it-off / status / teardown commands. No domain watch loop, no auto-rest, no comms — see
// the rationale in config.ts. The world persists in a named Docker volume across stop/start.
//
// Commands:
//   kindle   provision (create-or-adopt the container) + power on
//   rest     graceful stop (SIGTERM -> Valheim saves the world), keeps the container + volume
//   status   report whether it's running and where to join
//   destroy  delete the container AND its volume (wipes the world) — teardown only

import { Command } from 'commander';
import { DockerCompute } from '@bonfire/compute-docker';
import type { ComputeHandle } from '@bonfire/core';
import { loadConfig, type AppConfig } from './config.js';

function setup(): { compute: DockerCompute; handle: ComputeHandle; config: AppConfig } {
  const config = loadConfig(process.env);
  return {
    compute: new DockerCompute(),
    // DockerCompute resolves a handle by the container's stable name (provision is idempotent-adopt),
    // so the deterministic name is a valid handle for power/status/destroy — same trick as the
    // palworld-local one-shot ops.
    handle: { id: config.spec.name },
    config,
  };
}

const out = (msg: string): void => void process.stdout.write(`${msg}\n`);

const program = new Command();
program
  .name('bonfire-valheim')
  .description('Run a Valheim dedicated server on demand (manual on/off) via Docker.');

program
  .command('kindle')
  .description('Provision + power on the Valheim server')
  .action(async () => {
    const { compute, config } = setup();
    const { name } = config.spec;
    const { serverPort } = config;
    const handle = await compute.provision(config.spec); // create-or-adopt (keeps an existing world)
    await compute.powerOn(handle);
    out(`🔥 Kindled '${name}'.`);
    out('First boot downloads the dedicated server via SteamCMD — it can take several minutes.');
    out(`Watch progress:  docker logs -f ${name}`);
    out(`Players join on UDP ${serverPort} (+ query ${serverPort + 1}). See docs for how friends connect.`);
  });

program
  .command('rest')
  .description('Gracefully stop the server (it saves the world on shutdown); keeps the world volume')
  .action(async () => {
    const { compute, handle, config } = setup();
    await compute.powerOff(handle); // graceful: container.stop() -> SIGTERM -> Valheim saves + exits
    out(`💤 Rested '${config.spec.name}'. World saved and container stopped (volume kept). Kindle again anytime.`);
  });

program
  .command('status')
  .description('Show whether the server is running and where to join')
  .action(async () => {
    const { compute, handle, config } = setup();
    const { name } = config.spec;
    const { serverPort } = config;
    const state = await compute.getState(handle);
    switch (state.tag) {
      case 'Running':
        out(`✅ '${name}' is running (${state.health}).`);
        out(`   Join address: ${state.address ?? `localhost:${serverPort}`} (UDP).`);
        break;
      case 'Starting':
        out(`⏳ '${name}' is starting up...`);
        break;
      case 'Stopped':
        out(`💤 '${name}' is stopped. Run 'kindle' to start it.`);
        break;
      case 'Absent':
        out(`⚫ '${name}' does not exist yet. Run 'kindle' to create it.`);
        break;
      case 'Failed':
        out(`❌ '${name}' failed: ${state.reason}. Check 'docker logs ${name}'.`);
        break;
    }
  });

program
  .command('destroy')
  .description('Delete the container AND its world volume (teardown / start-over — irreversible)')
  .action(async () => {
    const { compute, handle, config } = setup();
    await compute.destroy(handle);
    out(`🧨 Destroyed '${config.spec.name}' (container + world volume). Nothing left.`);
  });

await program.parseAsync(process.argv);
