// FakeComms — in-memory CommunicationPort. Records outbound notifications and replays a queued
// list of inbound commands, so tests can both assert what was announced and drive the loop.

import type { CommunicationPort, DomainNotification, InboundCommand } from '@bonfire/core';

export class FakeComms implements CommunicationPort {
  readonly notifications: DomainNotification[] = [];
  private readonly inbound: InboundCommand[] = [];

  queue(...commands: InboundCommand[]): void {
    this.inbound.push(...commands);
  }

  async *receiveCommands(): AsyncIterable<InboundCommand> {
    for (;;) {
      const command = this.inbound.shift();
      if (command === undefined) return;
      yield command;
    }
  }

  async notify(notification: DomainNotification): Promise<void> {
    this.notifications.push(notification);
  }
}
