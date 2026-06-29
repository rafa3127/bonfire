// @bonfire/runtime — the imperative-shell runtime, port-agnostic: the watch-loop driver (WatchEngine,
// time injected as data) and the timer loop (runWatch). Shared by every composition root (the local
// CLI and the in-VM agent) so the watch logic lives in one place. No I/O of its own; the clock and the
// ports are injected, so it stays fully unit-testable.

export { WatchEngine } from './watch-engine.js';
export { runWatch, type Pollable, type RunWatchOptions } from './run-watch.js';
