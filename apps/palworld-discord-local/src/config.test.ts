import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const REQUIRED = {
  DISCORD_BOT_TOKEN: 'token',
  DISCORD_APP_ID: 'app-id',
  DISCORD_GUILD_ID: 'guild-id',
  ADMIN_PASSWORD: 'secret',
};

describe('loadConfig', () => {
  it('applies sensible defaults when only the required vars are set', () => {
    const config = loadConfig(REQUIRED);
    expect(config.discord).toEqual({
      botToken: 'token',
      appId: 'app-id',
      guildId: 'guild-id',
      channelWebhookUrl: undefined,
      channelId: undefined,
    });
    expect(config.spec.name).toBe('palworld');
    expect(config.spec.image).toBe('thijsvanloef/palworld-server-docker:latest');
    expect(config.spec.ports).toEqual([
      { port: 8211, protocol: 'udp' },
      { port: 25575, protocol: 'tcp' },
      { port: 8212, protocol: 'tcp' },
    ]);
    expect(config.spec.env).toMatchObject({
      ADMIN_PASSWORD: 'secret',
      RCON_ENABLED: 'true',
      REST_API_ENABLED: 'true',
      COMMUNITY: 'false',
    });
    expect(config.game).toEqual({
      host: '127.0.0.1',
      gamePort: 8211,
      rconPort: 25575,
      restPort: 8212,
      adminPassword: 'secret',
    });
    expect(config.archiveDir).toBe('.bonfire/archives');
    expect(config.graceSeconds).toBe(30);
    expect(config.readiness).toEqual({ pollIntervalMs: 10_000, timeoutMs: 900_000 });
  });

  it('accepts the optional webhook + channel restriction and validates the webhook URL', () => {
    const config = loadConfig({
      ...REQUIRED,
      DISCORD_CHANNEL_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/a',
      DISCORD_CHANNEL_ID: '42',
    });
    expect(config.discord.channelWebhookUrl).toBe('https://discord.com/api/webhooks/1/a');
    expect(config.discord.channelId).toBe('42');
    expect(() => loadConfig({ ...REQUIRED, DISCORD_CHANNEL_WEBHOOK_URL: 'not-a-url' })).toThrow();
  });

  it('coerces numeric env strings and applies overrides', () => {
    const config = loadConfig({
      ...REQUIRED,
      REST_PORT: '9000',
      GRACE_SECONDS: '5',
      CONTAINER_NAME: 'pal-discord-test',
    });
    expect(config.spec.name).toBe('pal-discord-test');
    expect(config.game.restPort).toBe(9000);
    expect(config.graceSeconds).toBe(5);
  });

  it.each(Object.keys(REQUIRED))('throws when %s is missing', (key) => {
    const env: Record<string, string | undefined> = { ...REQUIRED };
    delete env[key];
    expect(() => loadConfig(env)).toThrow();
  });

  it('throws on an invalid numeric env', () => {
    expect(() => loadConfig({ ...REQUIRED, GAME_PORT: 'not-a-number' })).toThrow();
  });
});
