// Pure formatter: DomainNotification -> a Discord message string (themed, Markdown). Kept separate
// from the notifier so it is trivially unit-tested. The notifier wraps this string in the webhook
// JSON body; this module never touches I/O.

import type { DomainNotification } from '@bonfire/core';

export function formatNotification(notification: DomainNotification): string {
  switch (notification.tag) {
    case 'StateChanged':
      return `🔥 State: \`${notification.from}\` → \`${notification.to}\``;
    case 'PlayersUpdate':
      return `🎮 Players online: ${notification.count}`;
    case 'GoingDark':
      return `🌑 Going dark — reason: ${notification.reason}`;
    case 'Error':
      return `⚠️ Error: ${notification.message}`;
    /* v8 ignore next 2 */
    default:
      return assertNever(notification);
  }
}

// Unreachable exhaustiveness guard (the notification switch is total). Whole function ignored so
// it doesn't count as an uncovered function under the 100% gate.
/* v8 ignore start */
function assertNever(x: never): never {
  throw new Error(`comms-discord: unknown notification ${JSON.stringify(x)}`);
}
/* v8 ignore stop */
