// The work leg's pieces (ADR 0018 D2) over fakes: the metadata token mint, the fire-and-forget
// dispatcher, the OIDC authorizer and the /work boundary parsing — no metadata server, no live
// service, no Google JWKS.

import { describe, expect, it } from 'vitest';
import {
  createWorkAuthorizer,
  createWorkDispatcher,
  fetchIdentityToken,
  parseWorkJob,
  type IdTokenPayload,
  type WorkFetch,
  type WorkJob,
  type WorkResponse,
} from './work.js';

const SELF_URL = 'https://bonfire-discord-123.us-east1.run.app';
const JOB: WorkJob = {
  parsed: { intent: { tag: 'Light' }, tier: 'gamer' },
  game: 'palworld', // the work leg resumes against the right wiring (ADR 0019 D1)
  authorized: true,
  interactionToken: 'tok-1',
};

interface Call {
  url: string;
  init: { method?: string; headers: Record<string, string>; body?: string };
}

function fakeFetch(respond: (url: string) => Partial<WorkResponse>): { fetch: WorkFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: WorkFetch = (url, init) => {
    calls.push({ url, init });
    const r = respond(url);
    return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(''), ...r });
  };
  return { fetch, calls };
}

// The dispatcher is fire-and-forget (returns synchronously); drain the microtask chain it left.
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

describe('fetchIdentityToken', () => {
  it('asks the metadata server for an id-token with the audience and the mandatory header', async () => {
    const { fetch, calls } = fakeFetch(() => ({ text: () => Promise.resolve('the-token\n') }));
    const token = await fetchIdentityToken(fetch, SELF_URL);
    expect(token).toBe('the-token'); // trimmed — metadata answers plain text
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=${encodeURIComponent(SELF_URL)}`,
    );
    expect(calls[0]?.init.headers).toEqual({ 'Metadata-Flavor': 'Google' });
  });

  it('is fatal on a non-2xx (a work POST without a token could only 401)', async () => {
    const { fetch } = fakeFetch(() => ({ ok: false, status: 403 }));
    await expect(fetchIdentityToken(fetch, SELF_URL)).rejects.toThrow(/HTTP 403/);
  });
});

describe('createWorkDispatcher', () => {
  it('POSTs the job to its own /work with the minted Bearer token', async () => {
    const { fetch, calls } = fakeFetch((url) =>
      url.includes('metadata.google.internal') ? { text: () => Promise.resolve('id-tok') } : {},
    );
    const errors: string[] = [];
    createWorkDispatcher({ selfUrl: SELF_URL, fetchImpl: fetch, log: { error: (m) => void errors.push(m) } })(JOB);
    await flush();
    expect(errors).toEqual([]);
    expect(calls).toHaveLength(2); // token mint, then the self-POST
    const post = calls[1];
    expect(post?.url).toBe(`${SELF_URL}/work`);
    expect(post?.init.method).toBe('POST');
    expect(post?.init.headers['authorization']).toBe('Bearer id-tok');
    expect(JSON.parse(post?.init.body ?? '')).toEqual(JOB);
  });

  it('logs a rejected fetch instead of throwing (the ack must never die with the dispatch)', async () => {
    const failing: WorkFetch = () => Promise.reject(new Error('metadata unreachable'));
    const errors: string[] = [];
    expect(() =>
      createWorkDispatcher({ selfUrl: SELF_URL, fetchImpl: failing, log: { error: (m) => void errors.push(m) } })(JOB),
    ).not.toThrow();
    await flush();
    expect(errors[0]).toMatch(/work dispatch failed \(Light\): metadata unreachable/);
  });

  it('logs a non-2xx work response (best-effort observation of the work leg)', async () => {
    const { fetch } = fakeFetch((url) =>
      url.includes('metadata.google.internal') ? { text: () => Promise.resolve('t') } : { ok: false, status: 500 },
    );
    const errors: string[] = [];
    createWorkDispatcher({ selfUrl: SELF_URL, fetchImpl: fetch, log: { error: (m) => void errors.push(m) } })(JOB);
    await flush();
    expect(errors[0]).toMatch(/POST \/work -> HTTP 500/);
  });
});

describe('createWorkAuthorizer', () => {
  const SA = 'bonfire-discord@p.iam.gserviceaccount.com';

  function authorizer(payload: IdTokenPayload | undefined, expectToken?: string) {
    const seen: { idToken: string; audience: string }[] = [];
    const authorize = createWorkAuthorizer({
      verifier: {
        verifyIdToken: (options) => {
          seen.push(options);
          if (expectToken !== undefined && options.idToken !== expectToken) {
            return Promise.reject(new Error('invalid signature'));
          }
          return Promise.resolve({ getPayload: () => payload });
        },
      },
      audience: SELF_URL,
      invokerSa: SA,
    });
    return { authorize, seen };
  }

  it('accepts a verified token from our own runtime SA, checked against the service audience', async () => {
    const { authorize, seen } = authorizer({ email: SA, email_verified: true });
    await expect(authorize('Bearer good')).resolves.toBe(true);
    expect(seen).toEqual([{ idToken: 'good', audience: SELF_URL }]);
  });

  it('rejects an absent or non-Bearer header without ever consulting the verifier', async () => {
    const { authorize, seen } = authorizer({ email: SA, email_verified: true });
    await expect(authorize(undefined)).resolves.toBe(false);
    await expect(authorize('Basic dXNlcg==')).resolves.toBe(false);
    expect(seen).toEqual([]);
  });

  it('rejects a token the library refuses (bad signature / expiry / audience)', async () => {
    const { authorize } = authorizer({ email: SA, email_verified: true }, 'only-this');
    await expect(authorize('Bearer forged')).resolves.toBe(false);
  });

  it('rejects a valid Google token from any OTHER caller, an unverified email, or no payload', async () => {
    await expect(authorizer({ email: 'attacker@gmail.com', email_verified: true }).authorize('Bearer t')).resolves.toBe(false);
    await expect(authorizer({ email: SA, email_verified: false }).authorize('Bearer t')).resolves.toBe(false);
    await expect(authorizer({ email: SA }).authorize('Bearer t')).resolves.toBe(false);
    await expect(authorizer(undefined).authorize('Bearer t')).resolves.toBe(false);
  });
});

describe('parseWorkJob', () => {
  it('round-trips a serialized job', () => {
    expect(parseWorkJob(JSON.parse(JSON.stringify(JOB)))).toEqual(JOB);
  });

  it('rejects unknown intents, missing tokens, missing game keys and non-objects', () => {
    expect(parseWorkJob({ ...JOB, parsed: { intent: { tag: 'Explode' }, tier: 'gamer' } })).toBeNull();
    expect(parseWorkJob({ ...JOB, interactionToken: '' })).toBeNull();
    expect(parseWorkJob({ ...JOB, game: '' })).toBeNull();
    expect(parseWorkJob({ ...JOB, game: undefined })).toBeNull(); // a pre-0019 job cannot sneak through
    expect(parseWorkJob(undefined)).toBeNull();
    expect(parseWorkJob('light')).toBeNull();
  });
});
