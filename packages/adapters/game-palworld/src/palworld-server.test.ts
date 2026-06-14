import { describe, expect, it } from 'vitest';
import { gameContract } from '@bonfire/test-support';
import { type HttpClient, type HttpInit, PalworldServer } from './palworld-server.js';

const ok = (value: unknown): { ok: true; status: 200; json: () => Promise<unknown> } => ({
  ok: true,
  status: 200,
  json: async () => value,
});

function makeServer(http: HttpClient): PalworldServer {
  return new PalworldServer({ baseUrl: 'http://host:8212/', adminPassword: 'pw', http });
}

describe('PalworldServer', () => {
  it('getActivePlayers parses the REST player list and sends Basic auth', async () => {
    let seenAuth: string | undefined;
    const server = makeServer(async (url, init) => {
      expect(url).toBe('http://host:8212/v1/api/players');
      seenAuth = init?.headers?.['Authorization'];
      return ok({ players: [{ name: 'Ash', userId: 'steam_1' }] });
    });
    expect(await server.getActivePlayers()).toEqual([{ name: 'Ash', steamId: 'steam_1' }]);
    expect(seenAuth).toMatch(/^Basic /);
  });

  it('getActivePlayers throws on a non-2xx response', async () => {
    const server = makeServer(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    await expect(server.getActivePlayers()).rejects.toThrow(/500/);
  });

  it('status is Online with the player count when reachable', async () => {
    const server = makeServer(async () => ok({ players: [{ name: 'Ash' }, { name: 'Solaire' }] }));
    expect(await server.status()).toEqual({ tag: 'Online', players: 2 });
  });

  it('status is Unreachable on a non-2xx response or a network error', async () => {
    expect(await makeServer(async () => ({ ok: false, status: 502, json: async () => ({}) })).status()).toEqual({
      tag: 'Unreachable',
    });
    expect(
      await makeServer(async () => {
        throw new Error('ECONNREFUSED');
      }).status(),
    ).toEqual({ tag: 'Unreachable' });
  });

  it('saveAndShutdown posts save then shutdown with the grace window', async () => {
    const calls: Array<{ url: string; init?: HttpInit }> = [];
    const server = makeServer(async (url, init) => {
      calls.push({ url, init });
      return ok({});
    });
    await server.saveAndShutdown({ graceSeconds: 30, message: 'bye' });
    expect(calls.map((c) => c.url)).toEqual([
      'http://host:8212/v1/api/save',
      'http://host:8212/v1/api/shutdown',
    ]);
    expect(JSON.parse(calls[1]?.init?.body ?? '{}')).toEqual({ waittime: 30, message: 'bye' });
  });
});

// The shared GameServerPort contract, against PalworldServer with a fake HTTP client (unit).
gameContract(
  'PalworldServer',
  () =>
    makeServer(async (url) =>
      ok(url.includes('/v1/api/players') ? { players: [{ name: 'Ash' }] } : {}),
    ),
);
