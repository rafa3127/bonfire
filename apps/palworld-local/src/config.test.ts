import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('applies sensible defaults when only ADMIN_PASSWORD is set', () => {
    const config = loadConfig({ ADMIN_PASSWORD: 'secret' });
    expect(config.spec.name).toBe('palworld');
    expect(config.spec.image).toBe('thijsvanloef/palworld-server-docker:latest');
    expect(config.spec.platform).toBe('linux/amd64');
    expect(config.spec.ports).toEqual([
      { port: 8211, protocol: 'udp' },
      { port: 25575, protocol: 'tcp' },
      { port: 8212, protocol: 'tcp' },
    ]);
    expect(config.spec.volumes).toEqual([{ name: 'palworld-saves', mountPath: '/palworld' }]);
    expect(config.spec.env).toMatchObject({
      ADMIN_PASSWORD: 'secret',
      RCON_ENABLED: 'true',
      RCON_PORT: '25575',
      REST_API_ENABLED: 'true',
      COMMUNITY: 'false',
    });
    expect(config.session).toEqual({
      emberGraceMs: 600_000,
      kindleTimeoutMs: 600_000,
      dousingTimeoutMs: 120_000,
      unreachableGraceMs: 120_000,
      defaultGraceSeconds: 30,
    });
    expect(config.pollIntervalMs).toBe(30_000);
    expect(config.game).toEqual({ host: '127.0.0.1', rconPort: 25575, restPort: 8212, adminPassword: 'secret' });
    expect(config.archiveDir).toBe('.bonfire/archives');
  });

  it('coerces numeric env strings and applies overrides', () => {
    const config = loadConfig({
      ADMIN_PASSWORD: 'pw',
      GAME_PORT: '9999',
      EMBER_GRACE_MS: '120000',
      UNREACHABLE_GRACE_MS: '45000',
      PLAYERS: '4',
      CONTAINER_NAME: 'pal-test',
    });
    expect(config.spec.name).toBe('pal-test');
    expect(config.spec.ports[0]).toEqual({ port: 9999, protocol: 'udp' });
    expect(config.spec.env.PLAYERS).toBe('4');
    expect(config.session.emberGraceMs).toBe(120_000);
    expect(config.session.unreachableGraceMs).toBe(45_000);
  });

  it('throws when ADMIN_PASSWORD is missing', () => {
    expect(() => loadConfig({})).toThrow();
  });

  it('throws on an invalid numeric env', () => {
    expect(() => loadConfig({ ADMIN_PASSWORD: 'pw', GAME_PORT: 'not-a-number' })).toThrow();
  });
});
