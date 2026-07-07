// Pure mapping from the adapter's SlashCommand definitions to the Discord REST API v10 body for
// guild-scoped command registration. Kept separate from the I/O script (register-commands.ts) so
// the shape is unit-testable.

import type { SlashCommand } from '@bonfire/comms-discord';

// Discord's ApplicationCommandOptionType.Subcommand.
const SUBCOMMAND = 1;

export interface CommandRegistration {
  readonly name: string;
  readonly description: string;
  readonly default_member_permissions?: string;
  readonly options: readonly { type: number; name: string; description: string }[];
}

export function toRegistrationPayload(commands: readonly SlashCommand[]): CommandRegistration[] {
  return commands.map((command) => ({
    name: command.name,
    description: command.description,
    ...(command.default_member_permissions !== undefined
      ? { default_member_permissions: command.default_member_permissions }
      : {}),
    options: command.options.map((sub) => ({ type: SUBCOMMAND, name: sub.name, description: sub.description })),
  }));
}
