import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { buildRegistry, channelResolver } from './games.js';

const env = {
  DISCORD_PUBLIC_KEY: 'ab'.repeat(32),
  DISCORD_APP_ID: 'app-id',
  ADMIN_PASSWORD: 'secret',
  GCP_PROJECT: 'bonfire-servers',
  GCS_BUCKET: 'save-bucket',
  HEARTBEAT_BUCKET: 'hb-bucket',
  DISCORD_CHANNEL_ID: 'chan-pal',
  ASTRONEER_CHANNEL_ID: 'chan-astro',
  ASTRONEER_OWNER_NAME: 'TheOwner',
  ASTRONEER_SERVER_PASSWORD: 'join-pass',
  ASTRONEER_CONSOLE_PASSWORD: 'console-pass',
  ASTRONEER_AGENT_IMAGE: 'repo/astroneer-agent:1',
};

describe('buildRegistry', () => {
  it('holds one entry per configured game, keyed by instance name', () => {
    const registry = buildRegistry(loadConfig(env));
    expect([...registry.keys()].sort()).toEqual(['astroneer', 'palworld']);
    expect(registry.get('palworld')?.wiring.channelId).toBe('chan-pal');
    expect(registry.get('astroneer')?.wiring.channelId).toBe('chan-astro');
  });

  it('includes the any-channel wildcard game when the first game is unbound', () => {
    const { DISCORD_CHANNEL_ID: _unbound, ...rest } = env;
    const registry = buildRegistry(loadConfig(rest));
    expect([...registry.keys()].sort()).toEqual(['astroneer', 'palworld']);
  });

  it('gives each game its OWN operations gate (ADR 0019 D1): one game saga never gates the other', () => {
    const registry = buildRegistry(loadConfig(env));
    const palworld = registry.get('palworld');
    const astroneer = registry.get('astroneer');
    if (palworld === undefined || astroneer === undefined) throw new Error('expected both games');

    // A Palworld wake in flight...
    palworld.gate.begin('wake', new Date('2026-07-16T12:00:00.000Z'));
    // ...is visible to later Palworld commands, and INVISIBLE to Astroneer's.
    expect(palworld.gate.current()?.kind).toBe('wake');
    expect(astroneer.gate.current()).toBeNull();

    // And ending one saga leaves the other's view untouched.
    astroneer.gate.begin('hibernate', new Date('2026-07-16T12:01:00.000Z'));
    palworld.gate.end();
    expect(palworld.gate.current()).toBeNull();
    expect(astroneer.gate.current()?.kind).toBe('hibernate');
  });
});

describe('channelResolver', () => {
  it('routes each bound channel to its game and refuses unknown channels when every game is bound', () => {
    const resolve = channelResolver(loadConfig(env));
    expect(resolve('chan-pal')).toBe('palworld');
    expect(resolve('chan-astro')).toBe('astroneer');
    expect(resolve('chan-unknown')).toBeUndefined();
    expect(resolve(undefined)).toBeUndefined();
  });

  it('falls back to the any-channel game when the first game is unbound (pre-0019 behavior preserved)', () => {
    const { DISCORD_CHANNEL_ID: _unbound, ...rest } = env;
    const resolve = channelResolver(loadConfig(rest));
    expect(resolve('chan-astro')).toBe('astroneer'); // the bound game still wins its channel
    expect(resolve('any-other-channel')).toBe('palworld');
    expect(resolve(undefined)).toBe('palworld');
  });
});
