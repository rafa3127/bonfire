import { describe, expect, it } from 'vitest';
import { routeInteraction } from './interaction.js';

// A realistic slash-command payload slice, as Discord posts it.
function commandBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 2,
    token: 'interaction-token',
    channel_id: 'chan-1',
    data: { name: 'bonfire', options: [{ name: 'light' }] },
    member: { permissions: '0' },
    ...overrides,
  };
}

describe('routeInteraction', () => {
  it('answers PING with pong (the endpoint-validation handshake)', () => {
    expect(routeInteraction({ type: 1 }, {})).toEqual({ kind: 'pong' });
  });

  it('routes a gamer command with its token, unauthorized by default', () => {
    const decision = routeInteraction(commandBody(), {});
    expect(decision).toEqual({
      kind: 'command',
      parsed: { intent: { tag: 'Light' }, tier: 'gamer' },
      authorized: false,
      token: 'interaction-token',
    });
  });

  it('authorizes a member whose bitfield carries Manage Server (32), even among other bits', () => {
    const manageGuildPlusOthers = String((1n << 5n) | (1n << 31n) | 1n);
    const decision = routeInteraction(commandBody({ member: { permissions: manageGuildPlusOthers } }), {});
    expect(decision).toMatchObject({ kind: 'command', authorized: true });
  });

  it('treats a missing or malformed permissions field as unauthorized', () => {
    expect(routeInteraction(commandBody({ member: {} }), {})).toMatchObject({ authorized: false });
    expect(routeInteraction(commandBody({ member: undefined }), {})).toMatchObject({ authorized: false });
    // Non-numeric permissions fail the schema -> the whole payload is a bad request, never authorized.
    expect(routeInteraction(commandBody({ member: { permissions: 'admin' } }), {})).toEqual({ kind: 'bad-request' });
  });

  it('refuses an unmapped channel when routing is configured', () => {
    const decision = routeInteraction(commandBody(), { channelId: 'other-channel' });
    expect(decision).toEqual({ kind: 'reject', content: '🌫️ This channel does not control any bonfire.' });
    expect(routeInteraction(commandBody(), { channelId: 'chan-1' })).toMatchObject({ kind: 'command' });
  });

  it('rejects an unknown command or subcommand', () => {
    const unknownCommand = commandBody({ data: { name: 'not-bonfire', options: [{ name: 'light' }] } });
    const unknownSub = commandBody({ data: { name: 'bonfire', options: [{ name: 'explode' }] } });
    const noSub = commandBody({ data: { name: 'bonfire' } });
    for (const body of [unknownCommand, unknownSub, noSub]) {
      expect(routeInteraction(body, {})).toEqual({ kind: 'reject', content: '❓ Unknown command.' });
    }
  });

  it('is a bad request when the payload is not an interaction this host serves', () => {
    expect(routeInteraction(undefined, {})).toEqual({ kind: 'bad-request' });
    expect(routeInteraction('garbage', {})).toEqual({ kind: 'bad-request' });
    expect(routeInteraction({ type: 3 }, {})).toEqual({ kind: 'bad-request' }); // component interaction
    expect(routeInteraction({ type: 2, token: 't' }, {})).toEqual({ kind: 'bad-request' }); // no data
    expect(routeInteraction({ type: 2, data: { name: 'bonfire' } }, {})).toEqual({ kind: 'bad-request' }); // no token
  });
});
