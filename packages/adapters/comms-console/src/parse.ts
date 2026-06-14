// Pure parser: a console input line -> an InboundCommand (or null if unrecognized).

import type { InboundCommand } from '@bonfire/core';

export function parseInboundCommand(line: string): InboundCommand | null {
  switch (line.trim().toLowerCase()) {
    case 'kindle':
      return { tag: 'Kindle' };
    case 'rest':
      return { tag: 'Rest' };
    case 'status':
      return { tag: 'Status' };
    case 'who':
      return { tag: 'Who' };
    case 'watch':
      return { tag: 'Watch' };
    default:
      return null;
  }
}
