import { describe, expect, it } from 'vitest';
import { parseInteraction } from './parse.js';

describe('parseInteraction', () => {
  it('maps gamer subcommands to gamer-tier intents', () => {
    expect(parseInteraction({ commandName: 'bonfire', subcommand: 'light' })).toEqual({
      intent: { tag: 'Light' },
      tier: 'gamer',
    });
    expect(parseInteraction({ commandName: 'bonfire', subcommand: 'status' })?.intent.tag).toBe('Status');
    expect(parseInteraction({ commandName: 'bonfire', subcommand: 'who' })?.intent.tag).toBe('Who');
    expect(parseInteraction({ commandName: 'bonfire', subcommand: 'help' })?.intent.tag).toBe('Help');
  });

  it('maps admin subcommands to admin-tier intents', () => {
    for (const [sub, tag] of [
      ['kindle', 'Kindle'],
      ['wake', 'Wake'],
      ['rest', 'Rest'],
      ['hibernate', 'Hibernate'],
      ['destroy', 'Destroy'],
      ['help', 'Help'],
    ] as const) {
      const parsed = parseInteraction({ commandName: 'bonfire-admin', subcommand: sub });
      expect(parsed).toEqual({ intent: { tag }, tier: 'admin' });
    }
  });

  it('returns null for an unknown subcommand within a known command', () => {
    expect(parseInteraction({ commandName: 'bonfire', subcommand: 'explode' })).toBeNull();
    expect(parseInteraction({ commandName: 'bonfire-admin', subcommand: 'light' })).toBeNull();
  });

  it('returns null for an unknown command', () => {
    expect(parseInteraction({ commandName: 'campfire', subcommand: 'light' })).toBeNull();
  });
});
