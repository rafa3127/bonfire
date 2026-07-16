#!/usr/bin/env node
// astroneer-local — composition root + CLI, the Milestone 6 sibling of palworld-local (ADR 0017
// D3). The imperative shell: it parses env, wires the real adapters, owns the clock (runWatch)
// and the inbound-command stream, and delegates all decisions to the domain via WatchEngine.
// Structurally identical to palworld-local — that identity IS the milestone's proof: only the
// spec (image/env/ports) and the GameServerPort wiring differ; core and every other adapter are
// consumed untouched.

import { Command } from 'commander';
import { ConsoleComms } from '@bonfire/comms-console';
import { DockerCompute } from '@bonfire/compute-docker';
import { LocalArchive } from '@bonfire/archive-local';
import { hibernate, wake, type CommunicationPort, type HibernationPorts } from '@bonfire/core';
import { runWatch, WatchEngine } from '@bonfire/runtime';
import { loadConfig } from './config.js';
import { createGameServer } from './game-wiring.js';

function buildSession(): { engine: WatchEngine; comms: ConsoleComms; pollIntervalMs: number } {
  const config = loadConfig(process.env);
  const comms = new ConsoleComms();
  const engine = new WatchEngine(
    { compute: new DockerCompute(), game: createGameServer(config.game), comms },
    config.session,
    config.spec,
  );
  return { engine, comms, pollIntervalMs: config.pollIntervalMs };
}

// One-shot operator ops (hibernate/wake/destroy). Same handle convention as palworld-local: the
// deterministic container name (spec.name) is the compute handle and the archive id.
function buildOps(): {
  ports: HibernationPorts;
  spec: ReturnType<typeof loadConfig>['spec'];
  archiveId: string;
  graceSeconds: number;
} {
  const config = loadConfig(process.env);
  return {
    ports: {
      compute: new DockerCompute(),
      game: createGameServer(config.game),
      archive: new LocalArchive(config.archiveDir),
    },
    spec: config.spec,
    archiveId: config.spec.name,
    graceSeconds: config.session.defaultGraceSeconds,
  };
}

// Concurrently consume operator commands typed into the running session (kindle/rest/status/who).
async function consumeInbound(engine: WatchEngine, comms: CommunicationPort): Promise<void> {
  for await (const command of comms.receiveCommands()) {
    switch (command.tag) {
      case 'Kindle':
        await engine.dispatch({ tag: 'Kindle', at: new Date() });
        break;
      case 'Rest':
        await engine.dispatch({ tag: 'Rest', at: new Date() });
        break;
      case 'Status':
        await comms.notify({ tag: 'StateChanged', from: engine.currentState.tag, to: engine.currentState.tag });
        break;
      case 'Who':
      case 'Watch':
        break; // informational / no-op within an already-watching session
    }
  }
}

const program = new Command();
program
  .name('bonfire-astro')
  .description('Spin up an Astroneer server on demand; rest it by itself when idle.');

program
  .command('kindle')
  .argument('<game>', 'game to kindle (astroneer)')
  .description('Kindle the bonfire: provision, power on, then watch and auto-rest when idle')
  .action(async () => {
    const { engine, comms, pollIntervalMs } = buildSession();
    await engine.dispatch({ tag: 'Kindle', at: new Date() });
    void consumeInbound(engine, comms);
    await runWatch(engine, { pollIntervalMs });
  });

program
  .command('watch')
  .argument('<game>', 'game to watch')
  .description('Watch a session and auto-rest on inactivity (kindle/rest via console input)')
  .action(async () => {
    const { engine, comms, pollIntervalMs } = buildSession();
    void consumeInbound(engine, comms);
    await runWatch(engine, { pollIntervalMs });
  });

program
  .command('hibernate')
  .argument('<game>', 'game to hibernate (astroneer)')
  .description('Save, archive the world to cold storage, then destroy the compute (near-zero idle cost)')
  .action(async () => {
    const { ports, spec, archiveId, graceSeconds } = buildOps();
    await hibernate(ports, { spec, handle: { id: spec.name } }, { archiveId, graceSeconds });
    process.stdout.write(`Hibernated '${spec.name}' -> archive '${archiveId}'; compute destroyed.\n`);
  });

program
  .command('wake')
  .argument('<game>', 'game to wake (astroneer)')
  .description('Recreate the compute, restore the world from the archive, and power on')
  .action(async () => {
    const { ports, spec, archiveId } = buildOps();
    await wake(ports, { spec }, { archiveId });
    process.stdout.write(`Woke '${spec.name}' from archive '${archiveId}'; powered on.\n`);
  });

program
  .command('destroy')
  .argument('<game>', 'game to destroy (astroneer)')
  .description('Delete the compute and its disk outright, with no archive (dev teardown / nuke)')
  .action(async () => {
    const { ports, spec } = buildOps();
    await ports.compute.destroy({ id: spec.name });
    process.stdout.write(`Destroyed '${spec.name}' (compute + disk).\n`);
  });

await program.parseAsync(process.argv);
