// The host surface, exercised over real loopback HTTP (node:http + global fetch) with the sweep
// injected — no GCP anywhere. Auth is intentionally absent from the surface (Cloud Run IAM owns it).

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import type { SweepResult } from '@bonfire/watchdog';
import { createWatchdogServer, type WatchdogServerDeps } from './server.js';

const NOW = new Date('2026-07-07T12:00:00Z');

async function withServer(
  deps: WatchdogServerDeps,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server: Server = createWatchdogServer(deps);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err === undefined ? resolve() : reject(err))),
    );
  }
}

const quietLog = { info: (): void => undefined, error: (): void => undefined };

describe('createWatchdogServer', () => {
  it('POST /sweep runs one pass with the injected clock and returns the results', async () => {
    const results: SweepResult[] = [
      { name: 'palworld', decision: { action: 'hibernate', reason: 'stopped (rested) for 3600000ms' }, acted: true },
    ];
    const seen: Date[] = [];
    const sweep = (now: Date): Promise<SweepResult[]> => {
      seen.push(now);
      return Promise.resolve(results);
    };

    await withServer({ sweep, log: quietLog, clock: () => NOW }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/sweep`, { method: 'POST' });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ sweptAt: NOW.toISOString(), results: JSON.parse(JSON.stringify(results)) });
      expect(seen).toEqual([NOW]);
    });
  });

  it('logs one line per server plus the summary', async () => {
    const info: string[] = [];
    const log = { info: (msg: string): void => void info.push(msg), error: (): void => undefined };
    const results: SweepResult[] = [
      { name: 'a', decision: { action: 'none', reason: 'running with a fresh (or not-yet-published) heartbeat' }, acted: false },
      { name: 'b', decision: { action: 'force-stop', reason: 'stale' }, acted: true },
      { name: 'c', decision: { action: 'hibernate', reason: 'parked' }, acted: false, error: 'boom' },
    ];

    await withServer({ sweep: () => Promise.resolve(results), log, clock: () => NOW }, async (baseUrl) => {
      await fetch(`${baseUrl}/sweep`, { method: 'POST' });
    });

    expect(info).toHaveLength(4);
    expect(info[0]).toContain('sweep a: none');
    expect(info[0]).toContain('-> ok');
    expect(info[1]).toContain('sweep b: force-stop');
    expect(info[1]).toContain('-> acted');
    expect(info[2]).toContain('sweep c: hibernate');
    expect(info[2]).toContain('FAILED: boom');
    expect(info[3]).toContain('sweep done: 3 server(s)');
  });

  it('turns a sweep-level failure (e.g. the lister) into a 500 and logs it', async () => {
    const errors: string[] = [];
    const log = { info: (): void => undefined, error: (msg: string): void => void errors.push(msg) };

    await withServer({ sweep: () => Promise.reject(new Error('lister down')), log }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/sweep`, { method: 'POST' });
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'lister down' });
    });
    expect(errors).toEqual(['sweep failed: lister down']);

    // Non-Error throwables are stringified, not swallowed.
    await withServer({ sweep: () => Promise.reject('raw failure'), log }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/sweep`, { method: 'POST' });
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'raw failure' });
    });
  });

  it('GET /healthz answers cheaply without sweeping', async () => {
    let swept = false;
    const sweep = (): Promise<SweepResult[]> => {
      swept = true;
      return Promise.resolve([]);
    };
    await withServer({ sweep, log: quietLog }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/healthz`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(swept).toBe(false);
    });
  });

  it('anything else is a 404 (including the wrong method on /sweep)', async () => {
    await withServer({ sweep: () => Promise.resolve([]), log: quietLog }, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/sweep`)).status).toBe(404); // GET
      expect((await fetch(`${baseUrl}/other`, { method: 'POST' })).status).toBe(404);
    });
  });

  it('uses the wall clock when none is injected', async () => {
    const before = Date.now();
    await withServer({ sweep: () => Promise.resolve([]), log: quietLog }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/sweep`, { method: 'POST' });
      const body = (await res.json()) as { sweptAt: string };
      const sweptAt = new Date(body.sweptAt).getTime();
      expect(sweptAt).toBeGreaterThanOrEqual(before);
      expect(sweptAt).toBeLessThanOrEqual(Date.now());
    });
  });
});
