// ConsoleComms — CommunicationPort over stdin/stdout. Collaborators are injectable (`log`, `lines`)
// so all logic is unit-testable; the real wiring (pino logger + stdin readline) is the default and
// is exercised via integration, not unit.

import { createInterface } from 'node:readline';
import { pino } from 'pino';
import type { CommunicationPort, DomainNotification, InboundCommand } from '@bonfire/core';
import { formatNotification } from './format.js';
import { parseInboundCommand } from './parse.js';

export interface ConsoleCommsOptions {
  log?: (message: string) => void; // sink for notifications (default: pino to stdout)
  lines?: AsyncIterable<string>; // inbound command source (default: stdin, line by line)
}

export class ConsoleComms implements CommunicationPort {
  private readonly log: (message: string) => void;
  private readonly lines: AsyncIterable<string>;

  constructor(opts: ConsoleCommsOptions = {}) {
    // The `??` defaults are real I/O (pino logger / stdin readline) — exercised by integration,
    // not unit; ignore the default branches so the 100% gate doesn't demand we wire real I/O here.
    /* v8 ignore next 2 */
    this.log = opts.log ?? defaultLog();
    this.lines = opts.lines ?? stdinLines();
  }

  async *receiveCommands(): AsyncIterable<InboundCommand> {
    for await (const line of this.lines) {
      const command = parseInboundCommand(line);
      if (command !== null) yield command;
    }
  }

  async notify(notification: DomainNotification): Promise<void> {
    this.log(formatNotification(notification));
  }
}

// Real-I/O defaults: thin glue, covered by integration rather than unit.
/* v8 ignore start */
function defaultLog(): (message: string) => void {
  const logger = pino();
  return (message) => logger.info(message);
}

function stdinLines(): AsyncIterable<string> {
  return createInterface({ input: process.stdin, crlfDelay: Infinity });
}
/* v8 ignore stop */
