// Pure formatter: DomainNotification -> a one-line human-readable string. Kept separate from the
// adapter so it is trivially unit-tested.

import type { DomainNotification } from '@bonfire/core';

export function formatNotification(notification: DomainNotification): string {
  switch (notification.tag) {
    case 'StateChanged':
      return `[state] ${notification.from} -> ${notification.to}`;
    case 'PlayersUpdate':
      return `[players] ${notification.count} online`;
    case 'GoingDark':
      return `[going-dark] reason=${notification.reason}`;
    case 'Error':
      return `[error] ${notification.message}`;
    /* v8 ignore next 2 */
    default:
      return assertNever(notification);
  }
}

// Unreachable exhaustiveness guard (the notification switch is total). Whole function ignored so
// it doesn't count as an uncovered function under the 100% gate.
/* v8 ignore start */
function assertNever(x: never): never {
  throw new Error(`comms-console: unknown notification ${JSON.stringify(x)}`);
}
/* v8 ignore stop */
