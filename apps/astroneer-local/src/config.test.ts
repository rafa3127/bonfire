import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

// astroneer-local's boundary config (ADR 0017 D3). Required trio: the image refuses to boot
// without name/owner/password, and the console password is OUR control channel's credential.

const required = { SERVER_PASSWORD: 'join-pw', OWNER_NAME: 'Rafa', CONSOLE_PASSWORD: 'console-pw' };

describe('loadConfig (astroneer)', () => {
  it('applies sensible defaults when only the required vars are set', () => {
    const config = loadConfig(required);
    expect(config.spec.name).toBe('astroneer');
    expect(config.spec.image).toBe('barumel/docker-astroneer-server:latest');
    expect(config.spec.platform).toBe('linux/amd64');
    expect(config.spec.ports).toEqual([
      { port: 8777, protocol: 'udp' },
      { port: 1234, protocol: 'tcp' },
    ]);
    expect(config.spec.volumes).toEqual([{ name: 'astroneer-saves', mountPath: '/astroneer' }]);
    expect(config.spec.env).not.toHaveProperty('ASTRO_SERVER_PUBLIC_IP');
    expect(config.spec.env).toMatchObject({
      ASTRO_SERVER_NAME: 'Bonfire Astroneer',
      ASTRO_SERVER_OWNER_NAME: 'Rafa',
      ASTRO_SERVER_PASSWORD: 'join-pw',
      ASTRO_SERVER_PORT: '8777',
      CONSOLE_PORT: '1234',
      CONSOLE_PASSWORD: 'console-pw',
    });
    expect(config.session).toEqual({
      emberGraceMs: 600_000,
      kindleTimeoutMs: 900_000, // Wine + SteamCMD first boot is slow — wider than palworld's
      dousingTimeoutMs: 120_000,
      unreachableGraceMs: 120_000,
      defaultGraceSeconds: 30,
    });
    expect(config.pollIntervalMs).toBe(30_000);
    expect(config.game).toEqual({ host: '127.0.0.1', consolePort: 1234, consolePassword: 'console-pw' });
    expect(config.archiveDir).toBe('.bonfire/archives');
  });

  it('coerces numeric env strings and applies overrides', () => {
    const config = loadConfig({
      ...required,
      GAME_PORT: '9777',
      CONSOLE_PORT: '4321',
      EMBER_GRACE_MS: '120000',
      CONTAINER_NAME: 'astro-test',
      PUBLIC_IP: '192.168.0.10',
    });
    expect(config.spec.name).toBe('astro-test');
    expect(config.spec.ports).toEqual([
      { port: 9777, protocol: 'udp' },
      { port: 4321, protocol: 'tcp' },
    ]);
    expect(config.spec.env['ASTRO_SERVER_PORT']).toBe('9777');
    expect(config.spec.env['ASTRO_SERVER_PUBLIC_IP']).toBe('192.168.0.10');
    expect(config.game.consolePort).toBe(4321);
    expect(config.session.emberGraceMs).toBe(120_000);
  });

  it.each([
    ['SERVER_PASSWORD', { OWNER_NAME: 'Rafa', CONSOLE_PASSWORD: 'c' }],
    ['OWNER_NAME', { SERVER_PASSWORD: 'j', CONSOLE_PASSWORD: 'c' }],
    ['CONSOLE_PASSWORD', { SERVER_PASSWORD: 'j', OWNER_NAME: 'Rafa' }],
  ])('throws when %s is missing', (_name, env) => {
    expect(() => loadConfig(env)).toThrow();
  });

  it('throws on an invalid numeric env', () => {
    expect(() => loadConfig({ ...required, CONSOLE_PORT: 'not-a-number' })).toThrow();
  });
});
