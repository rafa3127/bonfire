#!/usr/bin/env node
// palworld-gce — the cloud composition root + CLI (commander). The external control plane (ADR 0008
// D5): discrete operator commands that bring a GCE-hosted server up/down and move its world to/from a
// GCS bucket. It does NOT run a watch loop — idle detection (auto-rest/hibernate) is a self-timed
// service inside the VM (Milestone 5). No domain logic lives here; hibernate/wake are core use-cases.

import { setTimeout as sleep } from 'node:timers/promises';
import { Command } from 'commander';
import { GceCompute } from '@bonfire/compute-gce';
import { GcsArchive } from '@bonfire/archive-gcs';
import { hibernate, wake, type ComputeHandle, type ComputePort } from '@bonfire/core';
import { loadConfig, type AppConfig } from './config.js';
import { createGameServer } from './game-wiring.js';

function newCompute(config: AppConfig): GceCompute {
  return new GceCompute(config.compute);
}

// A cloud VM's IP is dynamic and only exists once it is Running (ADR 0008 D3). Poll getState until the
// address appears, bounded by the kindle timeout (first boot pulls the game via SteamCMD).
async function waitForAddress(compute: ComputePort, handle: ComputeHandle, config: AppConfig): Promise<string> {
  const deadline = Date.now() + config.session.kindleTimeoutMs;
  for (;;) {
    const state = await compute.getState(handle);
    if (state.tag === 'Running' && state.address !== undefined) return state.address;
    if (state.tag === 'Failed') throw new Error(`compute '${handle.id}' failed: ${state.reason}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for '${handle.id}' to surface an address`);
    await sleep(5_000);
  }
}

// The address surfaced is `ip:gamePort`; the REST API lives at the same IP on REST_PORT.
function hostOf(address: string): string {
  return address.split(':')[0] ?? address;
}

const program = new Command();
program.name('bonfire-gce').description('Run a game server on GCE on demand; archive its world to GCS.');

program
  .command('kindle')
  .argument('<game>', 'game to kindle (e.g. palworld)')
  .description('Provision a GCE VM and power it on; the container boots via the VM startup script')
  .action(async () => {
    const config = loadConfig(process.env);
    const compute = newCompute(config);
    const handle = await compute.provision(config.spec);
    await compute.powerOn(handle);
    const address = await waitForAddress(compute, handle, config);
    process.stdout.write(
      `Kindled '${handle.id}' on GCE -> ${address}. The game boots in the VM (first boot pulls binaries via SteamCMD).\n`,
    );
  });

program
  .command('hibernate')
  .argument('<game>', 'game to hibernate (e.g. palworld)')
  .description('Save, archive the world to the GCS bucket, then destroy the VM and disk (near-zero idle cost)')
  .action(async () => {
    const config = loadConfig(process.env);
    const compute = newCompute(config);
    const handle: ComputeHandle = { id: config.spec.name };
    // Resolve the live address so the save can reach the running server before we tear it down.
    const host = hostOf(await waitForAddress(compute, handle, config));
    await hibernate(
      { compute, game: createGameServer(host, config.game.restPort, config.game.adminPassword), archive: new GcsArchive(config.bucket) },
      { spec: config.spec, handle },
      { archiveId: config.spec.name, graceSeconds: config.session.defaultGraceSeconds },
    );
    process.stdout.write(`Hibernated '${handle.id}' -> bucket '${config.bucket}'; VM + disk destroyed.\n`);
  });

program
  .command('wake')
  .argument('<game>', 'game to wake (e.g. palworld)')
  .description('Provision a fresh VM, restore the world from the GCS bucket, and power on')
  .action(async () => {
    const config = loadConfig(process.env);
    const compute = newCompute(config);
    // wake uses compute + archive only (provision -> load -> import -> powerOn); the game is never
    // contacted, so its host is irrelevant here.
    await wake(
      { compute, game: createGameServer('unused', config.game.restPort, config.game.adminPassword), archive: new GcsArchive(config.bucket) },
      { spec: config.spec },
      { archiveId: config.spec.name },
    );
    const address = await waitForAddress(compute, { id: config.spec.name }, config);
    process.stdout.write(`Woke '${config.spec.name}' from bucket '${config.bucket}' -> ${address}.\n`);
  });

program
  .command('destroy')
  .argument('<game>', 'game to destroy (e.g. palworld)')
  .description('Delete the VM and its disk outright, with no archive (dev teardown / nuke)')
  .action(async () => {
    const config = loadConfig(process.env);
    await newCompute(config).destroy({ id: config.spec.name });
    process.stdout.write(`Destroyed '${config.spec.name}' (VM + disk).\n`);
  });

await program.parseAsync(process.argv);
