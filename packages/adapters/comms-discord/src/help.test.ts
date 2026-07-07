import { describe, expect, it } from 'vitest';
import { GAMER_COMMAND, ADMIN_COMMAND } from './commands.js';
import { helpText } from './help.js';

describe('helpText', () => {
  // Ties the help to the registration data: every advertised subcommand must be explained by its
  // tier's help text (adding a subcommand without documenting it fails here).
  it('the gamer help mentions every /bonfire subcommand', () => {
    const text = helpText('gamer');
    for (const sub of GAMER_COMMAND.options.filter((s) => s.name !== 'help')) {
      expect(text).toContain(`/bonfire ${sub.name}`);
    }
  });

  it('the admin help mentions every /bonfire-admin subcommand and its guarantees', () => {
    const text = helpText('admin');
    for (const sub of ADMIN_COMMAND.options.filter((s) => s.name !== 'help')) {
      expect(text).toContain(`/bonfire-admin ${sub.name}`);
    }
    expect(text).toContain('NOT graceful'); // rest's guarantee is the one worth shouting about
  });

  it('the two tiers get different texts', () => {
    expect(helpText('gamer')).not.toBe(helpText('admin'));
  });

  // ADR 0014 D4: the hibernate line must promise exactly what the host delivers.
  it('the admin hibernate line follows the host mode', () => {
    expect(helpText('admin')).toContain('graceful save');
    expect(helpText('admin', { coldHibernate: false })).toContain('graceful save');
    const cold = helpText('admin', { coldHibernate: true });
    expect(cold).toContain('trusting the game autosave');
    expect(cold).not.toContain('graceful save →');
    for (const sub of ADMIN_COMMAND.options.filter((s) => s.name !== 'help')) {
      expect(cold).toContain(`/bonfire-admin ${sub.name}`);
    }
  });

  it('the mode only affects the admin tier', () => {
    expect(helpText('gamer', { coldHibernate: true })).toBe(helpText('gamer'));
  });
});
