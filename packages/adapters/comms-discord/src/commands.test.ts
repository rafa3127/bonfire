import { describe, expect, it } from 'vitest';
import { ADMIN_COMMAND, ADMIN_PERMISSION, ALL_COMMANDS, GAMER_COMMAND } from './commands.js';
import { parseInteraction } from './parse.js';

describe('slash command definitions', () => {
  it('exposes the gamer tier with no permission gate', () => {
    expect(GAMER_COMMAND.name).toBe('bonfire');
    expect(GAMER_COMMAND.default_member_permissions).toBeUndefined();
  });

  it('gates the admin tier behind a permission and a distinct namespace', () => {
    expect(ADMIN_COMMAND.name).toBe('bonfire-admin');
    expect(ADMIN_COMMAND.default_member_permissions).toBe(ADMIN_PERMISSION);
  });

  it('lists both tiers', () => {
    expect(ALL_COMMANDS).toEqual([GAMER_COMMAND, ADMIN_COMMAND]);
  });

  // Ties the registration data to the parser: every advertised subcommand must parse to an intent of
  // the matching tier (a missing/renamed mapping fails here, not silently in production).
  it('every advertised subcommand parses to an intent of its tier', () => {
    for (const sub of GAMER_COMMAND.options) {
      expect(parseInteraction({ commandName: GAMER_COMMAND.name, subcommand: sub.name })?.tier).toBe('gamer');
    }
    for (const sub of ADMIN_COMMAND.options) {
      expect(parseInteraction({ commandName: ADMIN_COMMAND.name, subcommand: sub.name })?.tier).toBe('admin');
    }
  });
});
