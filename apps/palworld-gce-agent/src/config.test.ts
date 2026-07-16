import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('agent loadConfig', () => {
  it('requires ADMIN_PASSWORD', () => {
    expect(() => loadConfig({})).toThrow(); // missing entirely
    expect(() => loadConfig({ ADMIN_PASSWORD: '' })).toThrow(/ADMIN_PASSWORD is required/); // present but empty
  });

  it('applies sane defaults (localhost REST, 30s poll, generous kindle timeout)', () => {
    const config = loadConfig({ ADMIN_PASSWORD: 'secret' });
    expect(config.game).toEqual({ restPort: 8212, adminPassword: 'secret' });
    expect(config.pollIntervalMs).toBe(30_000);
    expect(config.session).toEqual({
      emberGraceMs: 600_000,
      kindleTimeoutMs: 900_000,
      dousingTimeoutMs: 120_000,
      unreachableGraceMs: 120_000,
      defaultGraceSeconds: 30,
    });
  });

  it('coerces and overrides from the environment', () => {
    const config = loadConfig({
      ADMIN_PASSWORD: 'secret',
      REST_PORT: '9000',
      POLL_INTERVAL_MS: '5000',
      EMBER_GRACE_MS: '120000',
      GRACE_SECONDS: '0',
    });
    expect(config.game.restPort).toBe(9000);
    expect(config.pollIntervalMs).toBe(5_000);
    expect(config.session.emberGraceMs).toBe(120_000);
    expect(config.session.defaultGraceSeconds).toBe(0);
  });

  it('omits the heartbeat when no bucket is configured (local smoke)', () => {
    expect(loadConfig({ ADMIN_PASSWORD: 'secret' }).heartbeat).toBeUndefined();
  });

  it('enables the heartbeat (with a default prefix) when a bucket is set', () => {
    const config = loadConfig({ ADMIN_PASSWORD: 'secret', HEARTBEAT_BUCKET: 'beats' });
    expect(config.heartbeat).toEqual({ bucket: 'beats', prefix: 'heartbeats/' });

    const custom = loadConfig({ ADMIN_PASSWORD: 'secret', HEARTBEAT_BUCKET: 'beats', HEARTBEAT_PREFIX: 'hb/' });
    expect(custom.heartbeat).toEqual({ bucket: 'beats', prefix: 'hb/' });
  });

  it('omits the ready announcement when no channel webhook is configured (local smoke)', () => {
    expect(loadConfig({ ADMIN_PASSWORD: 'secret' }).announce).toBeUndefined();
  });

  it('enables the ready announcement (with the default game port) when the webhook is set', () => {
    const webhook = 'https://discord.com/api/webhooks/1/tok';
    const config = loadConfig({ ADMIN_PASSWORD: 'secret', DISCORD_CHANNEL_WEBHOOK_URL: webhook });
    expect(config.announce).toEqual({ webhookUrl: webhook, gamePort: 8211 });

    const custom = loadConfig({ ADMIN_PASSWORD: 'secret', DISCORD_CHANNEL_WEBHOOK_URL: webhook, GAME_PORT: '27015' });
    expect(custom.announce).toEqual({ webhookUrl: webhook, gamePort: 27_015 });
  });

  it('rejects a channel webhook that is not a URL', () => {
    expect(() => loadConfig({ ADMIN_PASSWORD: 'secret', DISCORD_CHANNEL_WEBHOOK_URL: 'not-a-url' })).toThrow();
  });
});
