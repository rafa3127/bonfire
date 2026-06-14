#!/usr/bin/env node
// palworld-local — composition root + CLI (commander). The imperative shell: it parses env, wires
// the real adapters, owns the clock (runWatch) and the inbound-command stream, and delegates all
// decisions to the domain via WatchEngine. No domain logic lives here.

import { Command } from 'commander';
import { ConsoleComms } from '@bonfire/comms-console';
import { DockerCompute } from '@bonfire/compute-docker';
import type { CommunicationPort } from '@bonfire/core';
import { loadConfig } from './config.js';
import { createGameServer } from './game-wiring.js';
import { runWatch } from './run-watch.js';
import { WatchEngine } from './watch-engine.js';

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
program.name('bonfire').description('Spin up a game server on demand; rest it by itself when idle.');

program
  .command('kindle')
  .argument('<game>', 'game to kindle (e.g. palworld)')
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

await program.parseAsync(process.argv);
