import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('agent loadConfig (astroneer)', () => {
  it('requires CONSOLE_PASSWORD', () => {
    expect(() => loadConfig({})).toThrow(); // missing entirely
    expect(() => loadConfig({ CONSOLE_PASSWORD: '' })).toThrow(/CONSOLE_PASSWORD is required/); // present but empty
  });

  it('applies sane defaults (console 1234, 30s poll, generous kindle timeout for Wine)', () => {
    const config = loadConfig({ CONSOLE_PASSWORD: 'secret' });
    expect(config.game).toEqual({ consolePort: 1234, consolePassword: 'secret' });
    expect(config.pollIntervalMs).toBe(30_000);
    expect(config.session).toEqual({
      emberGraceMs: 600_000,
      kindleTimeoutMs: 900_000,
      dousingTimeoutMs: 120_000,
      unreachableGraceMs: 120_000,
      defaultGraceSeconds: 30,
    });
  });

  it('coerces and overrides from the environment (the front door forwards the 30-min ember grace)', () => {
    const config = loadConfig({
      CONSOLE_PASSWORD: 'secret',
      CONSOLE_PORT: '4321',
      POLL_INTERVAL_MS: '5000',
      EMBER_GRACE_MS: '1800000',
      GRACE_SECONDS: '0',
    });
    expect(config.game.consolePort).toBe(4321);
    expect(config.pollIntervalMs).toBe(5_000);
    expect(config.session.emberGraceMs).toBe(1_800_000);
    expect(config.session.defaultGraceSeconds).toBe(0);
  });

  it('omits the heartbeat when no bucket is configured (local smoke)', () => {
    expect(loadConfig({ CONSOLE_PASSWORD: 'secret' }).heartbeat).toBeUndefined();
  });

  it('enables the heartbeat (with a default prefix) when a bucket is set', () => {
    const config = loadConfig({ CONSOLE_PASSWORD: 'secret', HEARTBEAT_BUCKET: 'beats' });
    expect(config.heartbeat).toEqual({ bucket: 'beats', prefix: 'heartbeats/' });

    const custom = loadConfig({ CONSOLE_PASSWORD: 'secret', HEARTBEAT_BUCKET: 'beats', HEARTBEAT_PREFIX: 'hb/' });
    expect(custom.heartbeat).toEqual({ bucket: 'beats', prefix: 'hb/' });
  });

  it('omits the ready announcement when no channel webhook is configured (local smoke)', () => {
    expect(loadConfig({ CONSOLE_PASSWORD: 'secret' }).announce).toBeUndefined();
  });

  it("enables the ready announcement (with the game's default port 8777) when the webhook is set", () => {
    const webhook = 'https://discord.com/api/webhooks/1/tok';
    const config = loadConfig({ CONSOLE_PASSWORD: 'secret', DISCORD_CHANNEL_WEBHOOK_URL: webhook });
    expect(config.announce).toEqual({ webhookUrl: webhook, gamePort: 8777 });

    const custom = loadConfig({ CONSOLE_PASSWORD: 'secret', DISCORD_CHANNEL_WEBHOOK_URL: webhook, GAME_PORT: '8888' });
    expect(custom.announce).toEqual({ webhookUrl: webhook, gamePort: 8_888 });
  });

  it('rejects a channel webhook that is not a URL', () => {
    expect(() => loadConfig({ CONSOLE_PASSWORD: 'secret', DISCORD_CHANNEL_WEBHOOK_URL: 'not-a-url' })).toThrow();
  });
});
