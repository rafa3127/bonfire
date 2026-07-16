// AstroneerServer — GameServerPort over the Astroneer dedicated server's TCP console (ADR 0017).
// The console transport is injectable so all logic is unit-testable with a fake; the default is
// the connect-per-command socket client. Differences from Palworld, absorbed here so the domain
// never notices: the grace wait is OURS (DSServerShutdown is immediate, no `waittime` exists) and
// `message` is accepted but unused (the game has no broadcast surface) — recorded in the ADR.

import type { GameServerPort, GameStatus, PlayerInfo } from '@bonfire/core';
import { socketConsole, type AstroneerConsole } from './console-client.js';
import { parsePlayers, parseStatistics } from './parse.js';

export interface AstroneerServerOptions {
  host: string; // e.g. 127.0.0.1
  consolePort: number; // ConsolePort from AstroServerSettings.ini
  consolePassword?: string; // ConsolePassword — first line of every connection when set
  console?: AstroneerConsole; // injectable transport (tests)
  sleep?: (ms: number) => Promise<void>; // injectable grace wait (tests)
}

export class AstroneerServer implements GameServerPort {
  private readonly console: AstroneerConsole;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: AstroneerServerOptions) {
    // The `??` defaults are real I/O / real time — exercised by integration, not unit.
    /* v8 ignore next 4 */
    this.console =
      opts.console ??
      socketConsole({ host: opts.host, port: opts.consolePort, ...(opts.consolePassword !== undefined ? { password: opts.consolePassword } : {}) });
    /* v8 ignore next */
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async status(): Promise<GameStatus> {
    try {
      const stats = parseStatistics(await this.console.query('DSServerStatistics'));
      return { tag: 'Online', players: stats.players, ...(stats.version !== undefined ? { version: stats.version } : {}) };
    } catch {
      return { tag: 'Unreachable' };
    }
  }

  async getActivePlayers(): Promise<PlayerInfo[]> {
    return parsePlayers(await this.console.query('DSListPlayers'));
  }

  async saveAndShutdown(opts: { graceSeconds: number; message?: string }): Promise<void> {
    // Save first, then grace, then shutdown — the clean-shutdown order the domain expects. The
    // wait lives here because Astroneer's shutdown is immediate; `message` has nowhere to go.
    await this.console.send('DSSaveGame');
    if (opts.graceSeconds > 0) await this.sleep(opts.graceSeconds * 1000);
    await this.console.send('DSServerShutdown');
  }
}
