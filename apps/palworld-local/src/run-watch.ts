// The timer loop: repeatedly poll a target at a fixed interval. The clock, sleep and stop-condition
// are injectable so the loop is testable without real timers; the defaults use the real clock.

export interface Pollable {
  poll(now: Date): Promise<void>;
}

export interface RunWatchOptions {
  pollIntervalMs: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  shouldContinue?: () => boolean;
}

export async function runWatch(target: Pollable, opts: RunWatchOptions): Promise<void> {
  const now = opts.now ?? (() => new Date());
  const sleep = opts.sleep ?? realSleep;
  const shouldContinue = opts.shouldContinue ?? (() => true);

  while (shouldContinue()) {
    await target.poll(now());
    if (!shouldContinue()) break;
    await sleep(opts.pollIntervalMs);
  }
}

/* v8 ignore start */
function realSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
/* v8 ignore stop */
