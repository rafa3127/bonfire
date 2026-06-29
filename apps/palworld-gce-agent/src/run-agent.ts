// The agent's orchestration, factored out of main.ts so it is testable with fakes (no cloud, no
// metadata server). It owns the in-VM lifecycle decision: adopt the running self, watch, and on rest
// stop the VM. The clock/sleep are injectable, so the whole kindle -> idle -> self-stop path is
// deterministically unit-testable — exactly like the WatchEngine it drives.

import type { ComputeHandle, ComputePort, SessionState } from '@bonfire/core';
import { runWatch, WatchEngine } from '@bonfire/runtime';

// The session is "live" (keep watching) in these states; once the domain decides to rest it enters
// Dousing — having already issued AND awaited SaveAndShutdown — or, on a forced path, Dark. Either
// way the watch loop stops and we power the VM down.
export function isWatching(tag: SessionState['tag']): boolean {
  return tag === 'Kindling' || tag === 'Lit' || tag === 'Embers';
}

export interface RunAgentOptions {
  pollIntervalMs: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

export async function runAgent(
  engine: WatchEngine,
  compute: ComputePort,
  self: ComputeHandle,
  opts: RunAgentOptions,
): Promise<void> {
  const now = opts.now ?? (() => new Date());
  // Adopt the already-running self (no-op provision/powerOn) -> Kindling -> first poll sees the live
  // server -> Lit, then watch for inactivity.
  await engine.dispatch({ tag: 'Kindle', at: now() });
  await runWatch(engine, {
    pollIntervalMs: opts.pollIntervalMs,
    ...(opts.now !== undefined ? { now: opts.now } : {}),
    ...(opts.sleep !== undefined ? { sleep: opts.sleep } : {}),
    shouldContinue: () => isWatching(engine.currentState.tag),
  });
  // Stop our own VM. Idempotent: a forced-unreachable path may have already stopped it via the engine.
  await compute.powerOff(self);
}
