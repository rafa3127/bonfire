// Readiness watcher — the ADR 0012 D6 result flow, shared by every front-door host (local gateway
// and cloud webhook): the interaction gets an immediate ack, the long operation runs async, and the
// OUTCOME is published to the channel webhook (which, unlike an interaction follow-up, has no
// 15-minute window). The compute reports Running within seconds of a light/kindle/wake, but the game
// inside takes minutes to accept players; this polls a READINESS PROBE until it answers true and
// then tells the channel it is ready to join.
//
// The probe is injected because "is the game up" is host-specific (found live in the batched run):
// the local host asks the game REST directly, but in the cloud that REST is firewalled to loopback
// (ADR 0011) — a REST probe from outside is blind by construction and always "times out", even
// against a perfectly healthy server. The cloud host probes the agent-published heartbeat instead
// (ADR 0012 D5.1: the heartbeat exists precisely because REST is walled).
//
// The sleep is injected so the loop is unit-testable without real time.

export interface ReadinessOptions {
  pollIntervalMs: number;
  timeoutMs: number;
}

export type Sleep = (ms: number) => Promise<void>;

// true = the game is up and joinable, as observed by whatever signal the host can actually reach.
export type ReadinessProbe = () => Promise<boolean>;

// The one "ready to join" success line, shared by this watcher and the in-VM AnnounceOnLit decorator
// (ADR 0018 D1) so players see the same message no matter which side of the wall announced it.
export function readyMessage(joinAddress: string): string {
  return `🔥 The bonfire is ready — join at \`${joinAddress}\`!`;
}

export async function announceWhenReady(
  isReady: ReadinessProbe,
  post: (content: string) => Promise<void>,
  joinAddress: string,
  opts: ReadinessOptions,
  /* v8 ignore next */
  sleep: Sleep = defaultSleep,
): Promise<void> {
  // Already ready on the first probe means this interaction started nothing (e.g. /light on an
  // already-lit server) — there is no boot to announce.
  if (await isReady()) return;

  for (let elapsed = 0; elapsed < opts.timeoutMs; elapsed += opts.pollIntervalMs) {
    await sleep(opts.pollIntervalMs);
    if (await isReady()) {
      await post(readyMessage(joinAddress));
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
