// Pure help texts for the two command tiers (ADR 0012 D4). One text per tier: the gamer help
// explains intent (light it, see who is around, the server rests by itself), the admin help
// explains mechanism and each verb's guarantees (graceful vs forced, what survives). Kept as data
// in its own module so it is trivially unit-tested and stays out of the handler's flow logic.

import type { CommandTier } from './parse.js';

const GAMER_HELP = [
  '**🔥 /bonfire — light it and play.**',
  '- `/bonfire light` — turn the server on. It figures out by itself whether that is a quick relight or a full restore from cold storage; a message follows when it is ready to join.',
  '- `/bonfire status` — is it lit, where, and how many are online.',
  '- `/bonfire who` — who is online right now.',
  '',
  '_When nobody plays for a while, the bonfire rests by itself — no command needed. Just `/bonfire light` it again._',
].join('\n');

// The hibernate line is per-mode (ADR 0014 D4): help must promise exactly what the host delivers.
const GRACEFUL_HIBERNATE_LINE =
  '- `/bonfire-admin hibernate` — graceful save → archive the whole world to cold storage → destroy the compute and disk. Near-zero idle cost; `/bonfire light` restores it. Needs the game up and reachable.';
const COLD_HIBERNATE_LINE =
  '- `/bonfire-admin hibernate` — power off (trusting the game autosave, NOT a requested save) → archive the whole world to cold storage → destroy the compute and disk. Near-zero idle cost; `/bonfire light` restores it.';

function adminHelp(coldHibernate: boolean): string {
  return [
    '**🛠️ /bonfire-admin — low-level controls.**',
    '- `/bonfire-admin kindle` — provision from scratch and power on (first boot of a server).',
    '- `/bonfire-admin wake` — restore the world from cold storage and power on (explicit).',
    '- `/bonfire-admin rest` — force power off, NOT graceful (no save is requested; relies on the game autosave). Container/VM and disk survive; relight is fast.',
    coldHibernate ? COLD_HIBERNATE_LINE : GRACEFUL_HIBERNATE_LINE,
    '- `/bonfire-admin destroy` — delete the compute and disk with NO archive. Dev escape hatch: the world is gone unless a previous hibernate archived it.',
    '',
    '_The graceful rest (save → warn → shutdown) is automatic-only: the idle watcher does it when nobody plays._',
  ].join('\n');
}

export interface HelpOptions {
  readonly coldHibernate?: boolean; // the host's hibernate mode (ADR 0014 D4); default graceful
}

export function helpText(tier: CommandTier, opts: HelpOptions = {}): string {
  return tier === 'admin' ? adminHelp(opts.coldHibernate === true) : GAMER_HELP;
}
