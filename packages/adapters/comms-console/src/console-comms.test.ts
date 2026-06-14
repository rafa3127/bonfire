import { describe, expect, it } from 'vitest';
import { commsContract } from '@bonfire/test-support';
import { ConsoleComms } from './console-comms.js';

async function* linesOf(...xs: string[]): AsyncIterable<string> {
  for (const x of xs) yield x;
}

describe('ConsoleComms', () => {
  it('notify writes the formatted notification to the log sink', async () => {
    const out: string[] = [];
    const comms = new ConsoleComms({ log: (m) => out.push(m), lines: linesOf() });
    await comms.notify({ tag: 'StateChanged', from: 'Lit', to: 'Embers' });
    await comms.notify({ tag: 'Error', message: 'x' });
    expect(out).toEqual(['[state] Lit -> Embers', '[error] x']);
  });

  it('receiveCommands yields recognized commands and skips the rest', async () => {
    const comms = new ConsoleComms({ log: () => {}, lines: linesOf('kindle', 'garbage', 'rest', '') });
    const received = [];
    for await (const command of comms.receiveCommands()) received.push(command);
    expect(received).toEqual([{ tag: 'Kindle' }, { tag: 'Rest' }]);
  });
});

// The same battery that the real adapters must pass (here ConsoleComms is fully unit-testable).
commsContract('ConsoleComms', () => new ConsoleComms({ log: () => {}, lines: linesOf() }));
