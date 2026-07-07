// The cloud leg of the D6 readiness flow: unlike the local proof, the join address is dynamic — it
// only exists once the VM is Running (ADR 0008 D3). So the watch is two bounded phases: poll the
// compute until an address surfaces, then hand off to the shared announceWhenReady (poll the game
// REST until it answers, post to the channel webhook). Best-effort by design: a failed announcement
// never affects the interaction that triggered it, and every phase posts its own timeout warning.

import type { ComputeHandle, ComputePort, GameServerPort } from '@bonfire/core';
import { announceWhenReady, type ReadinessOptions, type Sleep } from '@bonfire/comms-discord';

export interface ReadyWatchDeps {
  compute: ComputePort;
  gameAt: (host: string) => GameServerPort;
  post: (content: string) => Promise<void>; // the channel webhook
  sleep?: Sleep;
}

export interface ReadyWatchOptions extends ReadinessOptions {
  addressWaitMs: number; // bound on phase 1 (the VM surfacing its dynamic address)
}

export async function watchReadiness(
  deps: ReadyWatchDeps,
  handle: ComputeHandle,
  opts: ReadyWatchOptions,
  /* v8 ignore next */
  sleep: Sleep = deps.sleep ?? defaultSleep,
): Promise<void> {
  const address = await waitForAddress(deps.compute, handle, opts, sleep);
  if (address === null) {
    await deps.post(
      `⚠️ The bonfire did not surface an address within ${Math.round(opts.addressWaitMs / 60_000)} min — check the VM.`,
    );
    return;
  }
  await announceWhenReady(deps.gameAt(hostOf(address)), deps.post, address, opts, sleep);
}

// Poll getState until Running carries an address; null on timeout. Elapsed-accumulation (no wall
// clock) keeps it deterministic under an injected sleep.
async function waitForAddress(
  compute: ComputePort,
  handle: ComputeHandle,
  opts: ReadyWatchOptions,
  sleep: Sleep,
): Promise<string | null> {
  for (let elapsed = 0; ; elapsed += opts.pollIntervalMs) {
    const state = await compute.getState(handle);
    if (state.tag === 'Running' && state.address !== undefined) return state.address;
    if (elapsed >= opts.addressWaitMs) return null;
    await sleep(opts.pollIntervalMs);
  }
}

// The address is `ip:gamePort`; the REST client connects to the same ip on its own port.
function hostOf(address: string): string {
  const colon = address.indexOf(':');
  return colon === -1 ? address : address.slice(0, colon);
}

/* v8 ignore start */
const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/* v8 ignore stop */
