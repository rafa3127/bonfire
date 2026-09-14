// Sanity tests for the one piece of real logic in this thin app: the zod env -> ComputeSpec mapping.
// Not a coverage-gated file (apps/* are not gated), but the port/image/password mapping is exactly
// what a wrong edit would silently break, so it earns a guard.

import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const base = { SERVER_PASSWORD: 'secret123' };

describe('loadConfig', () => {
  it('rejects a missing or too-short password (Valheim requires >= 5 chars)', () => {
    expect(() => loadConfig({})).toThrow();
    expect(() => loadConfig({ SERVER_PASSWORD: 'abc' })).toThrow();
  });

  it('maps the password to the image env var SERVER_PASS', () => {
    const { spec } = loadConfig(base);
    expect(spec.env['SERVER_PASS']).toBe('secret123');
  });

  it('publishes the game port and the A2S query port (port + 1) over UDP', () => {
    const { spec } = loadConfig({ ...base, SERVER_PORT: '2456' });
    expect(spec.ports).toEqual([
      { port: 2456, protocol: 'udp' },
      { port: 2457, protocol: 'udp' },
    ]);
  });

  it('uses the lloesche image and mounts the world volume at /config by default', () => {
    const { spec } = loadConfig(base);
    expect(spec.image).toBe('lloesche/valheim-server:latest');
    expect(spec.volumes).toEqual([{ name: 'valheim-saves', mountPath: '/config' }]);
  });

  it('enables crossplay by default and can be turned off', () => {
    expect(loadConfig(base).spec.env['SERVER_ARGS']).toBe('-crossplay');
    expect(loadConfig({ ...base, CROSSPLAY: 'false' }).spec.env['SERVER_ARGS']).toBe('');
  });

  it('omits UPDATE_CRON unless explicitly set (no surprise mid-game restarts)', () => {
    expect(loadConfig(base).spec.env['UPDATE_CRON']).toBeUndefined();
    expect(loadConfig({ ...base, UPDATE_CRON: '0 4 * * *' }).spec.env['UPDATE_CRON']).toBe('0 4 * * *');
  });
});
