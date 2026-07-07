// Slash-command definitions for registration (ADR 0012 D4). Two top-level commands: `/bonfire` (the
// gamer tier, available to everyone in the guild) and `/bonfire-admin` (the admin tier). The admin
// tier is gated twice — a distinct namespace so a destructive verb is never triggered by accident,
// AND a Discord permission. Plain data: the host registers these with Discord; parse.ts maps an
// invocation back to an intent (the names here are the source of truth for both).

export interface SlashSubcommand {
  readonly name: string;
  readonly description: string;
}

export interface SlashCommand {
  readonly name: string;
  readonly description: string;
  readonly default_member_permissions?: string; // Discord permission bitfield (string); the admin gate
  readonly options: readonly SlashSubcommand[]; // subcommands
}

// Discord's "Manage Server" permission bit (1 << 5 = 32) — a sensible default admin gate. The host
// may further restrict the admin tier to a configured role.
export const ADMIN_PERMISSION = '32' as const;

export const GAMER_COMMAND: SlashCommand = {
  name: 'bonfire',
  description: 'Light the bonfire and see who is around.',
  options: [
    { name: 'light', description: 'Light the bonfire (turn the server on).' },
    { name: 'status', description: 'Is the bonfire lit, and how many are online?' },
    { name: 'who', description: 'Who is online right now?' },
    { name: 'help', description: 'What each /bonfire command does.' },
  ],
};

export const ADMIN_COMMAND: SlashCommand = {
  name: 'bonfire-admin',
  description: 'Low-level bonfire controls (admin only).',
  default_member_permissions: ADMIN_PERMISSION,
  options: [
    { name: 'kindle', description: 'Provision and power on (explicit).' },
    { name: 'wake', description: 'Restore the world from cold storage and power on.' },
    { name: 'rest', description: 'Force the server to power off (non-graceful).' },
    { name: 'hibernate', description: 'Save, archive the world, then destroy the VM and disk.' },
    { name: 'destroy', description: 'Delete the VM and disk with no archive.' },
    { name: 'help', description: 'What each admin command does and its guarantees.' },
  ],
};

export const ALL_COMMANDS: readonly SlashCommand[] = [GAMER_COMMAND, ADMIN_COMMAND];
