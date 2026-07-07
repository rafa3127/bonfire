// Inbound parsing for the Discord communicator (ADR 0012 D-form + D4). A transport-agnostic, minimal
// interaction shape -> a typed operator intent + its tier. Pure: the host (gateway or webhook)
// extracts the command/subcommand names from its transport payload; this maps them to an intent. The
// request/response handler (command-handler.ts) then runs the matching use-case. Mirrors
// comms-console/parse.ts (a line -> an InboundCommand).

// The operator's resolved intent. Adapter-local types (NOT core — core stays untouched, ADR 0012):
// `wake`/`hibernate` are core use-cases the handler calls, not InboundCommand variants.
export type CommandIntent =
  | { tag: 'Light' } // gamer: turn it on (the handler resolves powerOn vs wake by current state)
  | { tag: 'Status' } // gamer: is it up + how many online
  | { tag: 'Who' } // gamer: who is online
  | { tag: 'Help' } // both tiers: explain this tier's flows (the reply text is tier-specific)
  | { tag: 'Kindle' } // admin: explicit provision + power on
  | { tag: 'Wake' } // admin: explicit restore-from-archive + power on
  | { tag: 'Rest' } // admin: force power off (non-graceful; ADR 0012 D5.2)
  | { tag: 'Hibernate' } // admin: save + archive + destroy
  | { tag: 'Destroy' }; // admin: delete VM + disk, no archive

export type CommandTier = 'gamer' | 'admin';

export interface ParsedCommand {
  readonly intent: CommandIntent;
  readonly tier: CommandTier;
}

// The minimal slice of a Discord slash-command interaction this adapter needs. The host maps its
// transport payload (gateway event or webhook body) to this; parsing stays pure and testable.
export interface DiscordInteraction {
  readonly commandName: string; // 'bonfire' (gamer) | 'bonfire-admin' (admin)
  readonly subcommand: string; // 'light' | 'status' | 'kindle' | ...
}

const GAMER_INTENTS: Readonly<Record<string, CommandIntent>> = {
  light: { tag: 'Light' },
  status: { tag: 'Status' },
  who: { tag: 'Who' },
  help: { tag: 'Help' },
};

const ADMIN_INTENTS: Readonly<Record<string, CommandIntent>> = {
  kindle: { tag: 'Kindle' },
  wake: { tag: 'Wake' },
  rest: { tag: 'Rest' },
  hibernate: { tag: 'Hibernate' },
  destroy: { tag: 'Destroy' },
  help: { tag: 'Help' },
};

export function parseInteraction(interaction: DiscordInteraction): ParsedCommand | null {
  if (interaction.commandName === 'bonfire') {
    const intent = GAMER_INTENTS[interaction.subcommand];
    return intent === undefined ? null : { intent, tier: 'gamer' };
  }
  if (interaction.commandName === 'bonfire-admin') {
    const intent = ADMIN_INTENTS[interaction.subcommand];
    return intent === undefined ? null : { intent, tier: 'admin' };
  }
  return null;
}
