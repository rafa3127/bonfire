import { describe, expect, it } from 'vitest';
import { ADMIN_COMMAND, ADMIN_PERMISSION, ALL_COMMANDS, GAMER_COMMAND } from '@bonfire/comms-discord';
import { toRegistrationPayload } from './registration.js';

describe('toRegistrationPayload', () => {
  const payload = toRegistrationPayload(ALL_COMMANDS);

  it('maps every command with its subcommands typed as Subcommand (1)', () => {
    expect(payload.map((c) => c.name)).toEqual([GAMER_COMMAND.name, ADMIN_COMMAND.name]);
    for (const [i, command] of payload.entries()) {
      expect(command.description).toBe(ALL_COMMANDS[i].description);
      expect(command.options).toEqual(
        ALL_COMMANDS[i].options.map((sub) => ({ type: 1, name: sub.name, description: sub.description })),
      );
    }
  });

  it('carries the permission gate on the admin tier only', () => {
    const [gamer, admin] = payload;
    expect('default_member_permissions' in gamer).toBe(false);
    expect(admin.default_member_permissions).toBe(ADMIN_PERMISSION);
  });
});
