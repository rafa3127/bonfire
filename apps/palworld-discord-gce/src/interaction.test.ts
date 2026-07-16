import { describe, expect, it } from 'vitest';
import { routeInteraction, type ChannelRouting } from './interaction.js';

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

// The single-game wildcard: every channel routes to palworld (DISCORD_CHANNEL_ID unset).
const anyChannel: ChannelRouting = { gameForChannel: () => 'palworld' };

// The multi-game map (ADR 0019 D1): two bound channels, everything else refused.
const twoGames: ChannelRouting = {
  gameForChannel: (channelId) =>
    channelId === 'chan-1' ? 'palworld' : channelId === 'chan-astro' ? 'astroneer' : undefined,
};

describe('routeInteraction', () => {
  it('answers PING with pong (the endpoint-validation handshake)', () => {
    expect(routeInteraction({ type: 1 }, anyChannel)).toEqual({ kind: 'pong' });
  });

  it('routes a gamer command with its token and game, unauthorized by default', () => {
    const decision = routeInteraction(commandBody(), anyChannel);
    expect(decision).toEqual({
      kind: 'command',
      parsed: { intent: { tag: 'Light' }, tier: 'gamer' },
      authorized: false,
      token: 'interaction-token',
      game: 'palworld',
    });
  });

  it('routes each channel to ITS game (ADR 0019 D1)', () => {
    expect(routeInteraction(commandBody(), twoGames)).toMatchObject({ kind: 'command', game: 'palworld' });
    expect(routeInteraction(commandBody({ channel_id: 'chan-astro' }), twoGames)).toMatchObject({
      kind: 'command',
      game: 'astroneer',
    });
  });

  it('authorizes a member whose bitfield carries Manage Server (32), even among other bits', () => {
    const manageGuildPlusOthers = String((1n << 5n) | (1n << 31n) | 1n);
    const decision = routeInteraction(commandBody({ member: { permissions: manageGuildPlusOthers } }), anyChannel);
    expect(decision).toMatchObject({ kind: 'command', authorized: true });
  });

  it('treats a missing or malformed permissions field as unauthorized', () => {
    expect(routeInteraction(commandBody({ member: {} }), anyChannel)).toMatchObject({ authorized: false });
    expect(routeInteraction(commandBody({ member: undefined }), anyChannel)).toMatchObject({ authorized: false });
    // Non-numeric permissions fail the schema -> the whole payload is a bad request, never authorized.
    expect(routeInteraction(commandBody({ member: { permissions: 'admin' } }), anyChannel)).toEqual({ kind: 'bad-request' });
  });

  it('refuses an unmapped channel (same words as the single-entry policy it generalizes)', () => {
    const decision = routeInteraction(commandBody({ channel_id: 'chan-unknown' }), twoGames);
    expect(decision).toEqual({ kind: 'reject', content: '🌫️ This channel does not control any bonfire.' });
  });

  it('rejects an unknown command or subcommand', () => {
    const unknownCommand = commandBody({ data: { name: 'not-bonfire', options: [{ name: 'light' }] } });
    const unknownSub = commandBody({ data: { name: 'bonfire', options: [{ name: 'explode' }] } });
    const noSub = commandBody({ data: { name: 'bonfire' } });
    for (const body of [unknownCommand, unknownSub, noSub]) {
      expect(routeInteraction(body, anyChannel)).toEqual({ kind: 'reject', content: '❓ Unknown command.' });
    }
  });

  it('is a bad request when the payload is not an interaction this host serves', () => {
    expect(routeInteraction(undefined, anyChannel)).toEqual({ kind: 'bad-request' });
    expect(routeInteraction('garbage', anyChannel)).toEqual({ kind: 'bad-request' });
    expect(routeInteraction({ type: 3 }, anyChannel)).toEqual({ kind: 'bad-request' }); // component interaction
    expect(routeInteraction({ type: 2, token: 't' }, anyChannel)).toEqual({ kind: 'bad-request' }); // no data
    expect(routeInteraction({ type: 2, data: { name: 'bonfire' } }, anyChannel)).toEqual({ kind: 'bad-request' }); // no token
  });
});
