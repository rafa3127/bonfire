// Reusable CommunicationPort contract. Runs against FakeComms (unit) and ConsoleComms (unit too,
// since stdout is mockable). Asserts the channel-agnostic guarantees of the port.

import { describe, expect, it } from 'vitest';
import type { CommunicationPort, DomainNotification } from '@bonfire/core';

const everyNotification: DomainNotification[] = [
  { tag: 'StateChanged', from: 'Dark', to: 'Kindling' },
  { tag: 'PlayersUpdate', count: 2 },
  { tag: 'GoingDark', reason: 'idle' },
  { tag: 'Error', message: 'boom' },
];

export function commsContract(
  name: string,
  makeSubject: () => CommunicationPort | Promise<CommunicationPort>,
): void {
  describe(`CommunicationPort contract — ${name}`, () => {
    it('notify resolves for every notification variant', async () => {
      const comms = await makeSubject();
      for (const notification of everyNotification) {
        await expect(comms.notify(notification)).resolves.toBeUndefined();
      }
    });

    it('receiveCommands exposes an async iterator', async () => {
      const comms = await makeSubject();
      expect(typeof comms.receiveCommands()[Symbol.asyncIterator]).toBe('function');
    });
  });
}
