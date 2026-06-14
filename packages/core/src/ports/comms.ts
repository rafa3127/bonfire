// CommunicationPort — inbound operator commands and outbound domain notifications. Decouples the
// domain from the channel. First impl: ConsoleComms (stdin/stdout). Future: DiscordComms, WebComms.
// Source of truth for the signatures: docs/01-architecture.md.

import type { DomainNotification } from '../domain/notifications.js';

export type InboundCommand =
  | { tag: 'Kindle' }
  | { tag: 'Rest' }
  | { tag: 'Status' }
  | { tag: 'Who' }
  | { tag: 'Watch' };

export interface CommunicationPort {
  receiveCommands(): AsyncIterable<InboundCommand>;
  notify(notification: DomainNotification): Promise<void>;
}
