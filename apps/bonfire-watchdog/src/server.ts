// The Cloud Run host surface: a minimal node:http server whose only job is turning the Scheduler's
// POST into one sweep pass. Authentication deliberately lives OUTSIDE the app — the Cloud Run service
// requires an OIDC-authenticated invoker (only the Scheduler's SA is granted run.invoker), so a request
// that reaches this handler is already trusted and no token logic exists here. The sweep itself is
// injected, so the whole surface is unit-testable without GCP.

import { createServer, type Server } from 'node:http';
import type { SweepResult } from '@bonfire/watchdog';

export interface WatchdogServerDeps {
  sweep: (now: Date) => Promise<SweepResult[]>;
  log: { info(msg: string): void; error(msg: string): void };
  clock?: () => Date; // injectable for tests; defaults to the wall clock
}

export function createWatchdogServer(deps: WatchdogServerDeps): Server {
  const clock = deps.clock ?? ((): Date => new Date());

  return createServer((req, res) => {
    const respond = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    // Liveness probe (also handy for a manual smoke): cheap, no sweep.
    // /health, NOT /healthz: Google's frontend intercepts /healthz on run.app hosts and answers its
    // own 404 before the request ever reaches the container (found live in the batched run).
    if (req.method === 'GET' && req.url === '/health') {
      respond(200, { ok: true });
      return;
    }

    if (req.method !== 'POST' || req.url !== '/sweep') {
      respond(404, { error: 'not found' });
      return;
    }

    const now = clock();
    deps
      .sweep(now)
      .then((results) => {
        for (const r of results) {
          const outcome = r.error === undefined ? (r.acted ? 'acted' : 'ok') : `FAILED: ${r.error}`;
          deps.log.info(`sweep ${r.name}: ${r.decision.action} (${r.decision.reason}) -> ${outcome}`);
        }
        deps.log.info(`sweep done: ${results.length} server(s) at ${now.toISOString()}`);
        respond(200, { sweptAt: now.toISOString(), results });
      })
      .catch((err: unknown) => {
        // Only a failure BEFORE the per-server loop lands here (e.g. the lister); per-server failures
        // are isolated inside runSweep and reported in the results.
        const message = err instanceof Error ? err.message : String(err);
        deps.log.error(`sweep failed: ${message}`);
        respond(500, { error: message });
      });
  });
}
