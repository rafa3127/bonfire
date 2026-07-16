// The webhook surface over real loopback HTTP with REAL Ed25519 signatures (node:crypto keypairs) —
// no Discord, no GCP, no mocks of the crypto. The handler and the @original edit are injected.

import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { publicKeyFromHex, type ParsedCommand } from '@bonfire/comms-discord';
import { createDiscordServer, type DiscordServerDeps } from './server.js';
import type { WorkJob } from './work.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
function toDiscordHex(key: KeyObject): string {
  const spki = key.export({ format: 'der', type: 'spki' });
  return spki.subarray(spki.length - 32).toString('hex');
}
const verificationKey = publicKeyFromHex(toDiscordHex(publicKey));

function signedHeaders(body: string, timestamp = '1720000000'): Record<string, string> {
  const signature = cryptoSign(null, Buffer.concat([Buffer.from(timestamp), Buffer.from(body)]), privateKey);
  return {
    'content-type': 'application/json',
    'x-signature-ed25519': signature.toString('hex'),
    'x-signature-timestamp': timestamp,
  };
}

const COMMAND_BODY = JSON.stringify({
  type: 2,
  token: 'tok-1',
  channel_id: 'chan-1',
  data: { name: 'bonfire', options: [{ name: 'light' }] },
  member: { permissions: '32' },
});

const quietLog = { info: (): void => undefined, error: (): void => undefined };

interface Ran {
  parsed: ParsedCommand;
  authorized: boolean;
  reply: (content: string) => Promise<void>;
  game: string;
}

function deps(overrides: Partial<DiscordServerDeps> = {}): DiscordServerDeps & { ran: Ran[]; edits: [string, string][] } {
  const ran: Ran[] = [];
  const edits: [string, string][] = [];
  return {
    publicKey: verificationKey,
    gameForChannel: () => 'palworld', // the single-game wildcard, unless a test overrides it
    handleCommand: (parsed, ctx, reply, game) => {
      ran.push({ parsed, authorized: ctx.authorized, reply, game });
      return reply('outcome ✔');
    },
    editOriginal: (token, content) => {
      edits.push([token, content]);
      return Promise.resolve();
    },
    log: quietLog,
    ran,
    edits,
    ...overrides,
  };
}

async function withServer(
  d: DiscordServerDeps,
  run: (post: (body: string, headers?: Record<string, string>) => Promise<Response>, baseUrl: string) => Promise<void>,
): Promise<void> {
  const server: Server = createDiscordServer(d);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const post = (body: string, headers = signedHeaders(body)): Promise<Response> =>
    fetch(`${baseUrl}/interactions`, { method: 'POST', headers, body });
  try {
    await run(post, baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err === undefined ? resolve() : reject(err))));
  }
}

// The async continuation (handleCommand -> editOriginal) runs after the HTTP response; give the
// event loop a tick to flush it before asserting.
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('createDiscordServer — signature gate', () => {
  it('rejects an unsigned request', async () => {
    await withServer(deps(), async (post) => {
      const res = await post(COMMAND_BODY, { 'content-type': 'application/json' });
      expect(res.status).toBe(401);
    });
  });

  it('rejects a body that does not match its signature', async () => {
    await withServer(deps(), async (post) => {
      const res = await post(COMMAND_BODY, signedHeaders('{"type":1}')); // signed OTHER bytes
      expect(res.status).toBe(401);
    });
  });

  it('rejects a tampered timestamp', async () => {
    await withServer(deps(), async (post) => {
      const headers = { ...signedHeaders(COMMAND_BODY), 'x-signature-timestamp': '9999999999' };
      const res = await post(COMMAND_BODY, headers);
      expect(res.status).toBe(401);
    });
  });
});

describe('createDiscordServer — routing', () => {
  it('answers the PING handshake with PONG', async () => {
    const body = JSON.stringify({ type: 1 });
    await withServer(deps(), async (post) => {
      const res = await post(body);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ type: 1 });
    });
  });

  it('defers a command within the ack window, then edits @original with the outcome', async () => {
    const d = deps();
    await withServer(d, async (post) => {
      const res = await post(COMMAND_BODY);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ type: 5 }); // DEFERRED — the 3s ack
      await flush();
      expect(d.ran).toHaveLength(1);
      expect(d.ran[0]).toMatchObject({ parsed: { intent: { tag: 'Light' }, tier: 'gamer' }, authorized: true, game: 'palworld' });
      expect(d.edits).toEqual([['tok-1', 'outcome ✔']]);
    });
  });

  it('routes each channel to its game (ADR 0019 D1): the handler receives the resolved game key', async () => {
    const d = deps({ gameForChannel: (channelId) => (channelId === 'chan-1' ? 'astroneer' : undefined) });
    await withServer(d, async (post) => {
      const res = await post(COMMAND_BODY); // COMMAND_BODY posts from chan-1
      expect(await res.json()).toEqual({ type: 5 });
      await flush();
      expect(d.ran[0]).toMatchObject({ game: 'astroneer' });
    });
  });

  it('answers an unknown command ephemerally without running anything', async () => {
    const d = deps();
    const body = JSON.stringify({ type: 2, token: 't', data: { name: 'nope' } });
    await withServer(d, async (post) => {
      const res = await post(body);
      expect(await res.json()).toEqual({ type: 4, data: { content: '❓ Unknown command.', flags: 64 } });
      await flush();
      expect(d.ran).toHaveLength(0);
    });
  });

  it('refuses an unmapped channel when routing is configured', async () => {
    const d = deps({ gameForChannel: (channelId) => (channelId === 'the-right-channel' ? 'palworld' : undefined) });
    await withServer(d, async (post) => {
      const res = await post(COMMAND_BODY);
      const json = (await res.json()) as { type: number; data: { content: string } };
      expect(json.type).toBe(4);
      expect(json.data.content).toMatch(/does not control any bonfire/);
    });
  });

  it('is a 400 for verified-but-unsupported payloads (bad JSON, wrong type)', async () => {
    await withServer(deps(), async (post) => {
      expect((await post('not json at all')).status).toBe(400);
      expect((await post(JSON.stringify({ type: 3 }))).status).toBe(400);
    });
  });

  it('a handler/transport failure after the ack is logged, never thrown', async () => {
    const errors: string[] = [];
    const d = deps({
      handleCommand: () => Promise.reject(new Error('edit failed')),
      log: { info: (): void => undefined, error: (m: string): void => void errors.push(m) },
    });
    await withServer(d, async (post) => {
      const res = await post(COMMAND_BODY);
      expect(res.status).toBe(200); // the ack already went out
      await flush();
      expect(errors[0]).toMatch(/edit failed/);
    });
  });

  it('serves /health and 404s everything else, including /work when the leg is not wired', async () => {
    await withServer(deps(), async (_post, baseUrl) => {
      expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/interactions`)).status).toBe(404); // GET
      expect((await fetch(`${baseUrl}/other`, { method: 'POST' })).status).toBe(404);
      expect((await fetch(`${baseUrl}/work`, { method: 'POST' })).status).toBe(404); // local hosts have no work leg
    });
  });

  it('caps the body size', async () => {
    await withServer(deps(), async (post) => {
      const huge = '.'.repeat(1_100_000);
      const res = await post(huge, signedHeaders(huge));
      expect(res.status).toBe(413);
    });
  });
});

// ADR 0018 D2: with the work leg wired, the deferred continuation leaves as a self-addressed request
// instead of riding the interaction request, and POST /work executes it behind the OIDC gate.
describe('createDiscordServer — the self-addressed work leg (ADR 0018 D2)', () => {
  const JOB: WorkJob = {
    parsed: { intent: { tag: 'Light' }, tier: 'gamer' },
    game: 'palworld',
    authorized: true,
    interactionToken: 'tok-9',
  };

  // authorize accepts exactly 'Bearer good' (the shape main.ts wires via createWorkAuthorizer).
  function workDeps(overrides: Partial<DiscordServerDeps> = {}) {
    const dispatched: WorkJob[] = [];
    const authHeaders: (string | undefined)[] = [];
    const d = deps({
      work: {
        dispatch: (job) => void dispatched.push(job),
        authorize: (h) => {
          authHeaders.push(h);
          return Promise.resolve(h === 'Bearer good');
        },
      },
      ...overrides,
    });
    return { ...d, dispatched, authHeaders };
  }

  const postWork = (baseUrl: string, body: string, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${baseUrl}/work`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });

  it('a command acks DEFERRED and dispatches the job — nothing runs in-process anymore', async () => {
    const d = workDeps();
    await withServer(d, async (post) => {
      const res = await post(COMMAND_BODY);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ type: 5 }); // the ack is unchanged
      await flush();
      expect(d.dispatched).toEqual([
        { parsed: { intent: { tag: 'Light' }, tier: 'gamer' }, game: 'palworld', authorized: true, interactionToken: 'tok-1' },
      ]);
      expect(d.ran).toHaveLength(0); // the work belongs to the /work request now
      expect(d.edits).toEqual([]);
    });
  });

  it('POST /work without a valid token is a bodyless 401 and executes nothing', async () => {
    const d = workDeps();
    await withServer(d, async (_post, baseUrl) => {
      const unsigned = await postWork(baseUrl, JSON.stringify(JOB));
      expect(unsigned.status).toBe(401);
      expect(await unsigned.text()).toBe('');
      const forged = await postWork(baseUrl, JSON.stringify(JOB), { authorization: 'Bearer forged' });
      expect(forged.status).toBe(401);
      expect(d.authHeaders).toEqual([undefined, 'Bearer forged']);
      expect(d.ran).toHaveLength(0);
      expect(d.edits).toEqual([]);
    });
  });

  it('POST /work with our own token runs the handler, PATCHes @original, then answers 200', async () => {
    const d = workDeps();
    await withServer(d, async (_post, baseUrl) => {
      const res = await postWork(baseUrl, JSON.stringify(JOB), { authorization: 'Bearer good' });
      expect(res.status).toBe(200); // sent only after the handler finished — the request IS the work
      expect(await res.json()).toEqual({ ok: true });
      expect(d.ran).toHaveLength(1);
      expect(d.ran[0]).toMatchObject({ parsed: { intent: { tag: 'Light' }, tier: 'gamer' }, authorized: true, game: 'palworld' });
      expect(d.edits).toEqual([['tok-9', 'outcome ✔']]);
    });
  });

  it('POST /work rejects an authorized-but-malformed job with a 400', async () => {
    const d = workDeps();
    await withServer(d, async (_post, baseUrl) => {
      const res = await postWork(baseUrl, JSON.stringify({ nope: true }), { authorization: 'Bearer good' });
      expect(res.status).toBe(400);
      expect(d.ran).toHaveLength(0);
    });
  });

  it('a handler failure inside /work is logged and answered 500 (the dispatcher only observes)', async () => {
    const errors: string[] = [];
    const d = workDeps({
      handleCommand: () => Promise.reject(new Error('rest failed')),
      log: { info: (): void => undefined, error: (m: string): void => void errors.push(m) },
    });
    await withServer(d, async (_post, baseUrl) => {
      const res = await postWork(baseUrl, JSON.stringify(JOB), { authorization: 'Bearer good' });
      expect(res.status).toBe(500);
      expect(errors[0]).toMatch(/rest failed/);
    });
  });
});
