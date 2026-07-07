// Readiness watcher — the ADR 0012 D6 result flow, shared by every front-door host (local gateway
// and cloud webhook): the interaction gets an immediate ack, the long operation runs async, and the
// OUTCOME is published to the channel webhook (which, unlike an interaction follow-up, has no
// 15-minute window). The compute reports Running within seconds of a light/kindle/wake, but the game
// inside takes minutes to accept players; this polls the game REST until it answers and then tells
// the channel it is ready to join.
//
// The sleep is injected so the loop is unit-testable without real time.

import type { GameServerPort } from '@bonfire/core';

export interface ReadinessOptions {
  pollIntervalMs: number;
  timeoutMs: number;
}

export type Sleep = (ms: number) => Promise<void>;

export async function announceWhenReady(
  game: GameServerPort,
  post: (content: string) => Promise<void>,
  joinAddress: string,
  opts: ReadinessOptions,
  /* v8 ignore next */
  sleep: Sleep = defaultSleep,
): Promise<void> {
  // Already answering on the first probe means this interaction started nothing (e.g. /light on an
  // already-lit server) — there is no boot to announce.
  if ((await game.status()).tag === 'Online') return;

  for (let elapsed = 0; elapsed < opts.timeoutMs; elapsed += opts.pollIntervalMs) {
    await sleep(opts.pollIntervalMs);
    if ((await game.status()).tag === 'Online') {
      await post(`🔥 The bonfire is ready — join at \`${joinAddress}\`!`);
      return;
    }
  }
  await post(
    `⚠️ The bonfire did not become ready within ${Math.round(opts.timeoutMs / 60_000)} min — check the server logs.`,
  );
}

/* v8 ignore start */
const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/* v8 ignore stop */
