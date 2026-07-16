// The agent's orchestration, factored out of main.ts so it is testable with fakes (no cloud, no
// metadata server). It owns the in-VM lifecycle decision: adopt the running self, watch, and on rest
// stop the VM. The clock/sleep are injectable, so the whole kindle -> idle -> self-stop path is
// deterministically unit-testable — exactly like the WatchEngine it drives.
//
// A verbatim twin of palworld-gce-agent's run-agent.ts, deliberately (ADR 0019 D3): the agents are
// structural siblings and this file is game-agnostic — only main.ts's wiring names a game.

import type { ComputeHandle, ComputePort, GameServerPort, SessionState } from '@bonfire/core';
import type { HeartbeatPublisher } from '@bonfire/heartbeat';
import { runWatch, WatchEngine, type Pollable } from '@bonfire/runtime';

// The session is "live" (keep watching) in these states; once the domain decides to rest it enters
// Dousing — having already issued AND awaited SaveAndShutdown — or, on a forced path, Dark. Either
// way the watch loop stops and we power the VM down.
export function isWatching(tag: SessionState['tag']): boolean {
  return tag === 'Kindling' || tag === 'Lit' || tag === 'Embers';
}

// What the watchdog and the Discord front door need to publish a heartbeat each poll.
export interface HeartbeatWiring {
  publisher: HeartbeatPublisher;
  game: GameServerPort;
  serverId: string; // the id consumers read by (the VM/instance name)
}

// Wraps the WatchEngine so each poll also publishes a player-status heartbeat (ADR 0013 D5) — online +
// roster, what players see — to the shared store. Best-effort: a publish (or game) hiccup must NEVER
// break the watch loop, mirroring the engine's own port-failure resilience (ADR 0005).
export class HeartbeatPublishingPoll implements Pollable {
  constructor(
    private readonly inner: Pollable,
    private readonly wiring: HeartbeatWiring,
  ) {}

  async poll(now: Date): Promise<void> {
    await this.inner.poll(now);
    try {
      const online = (await this.wiring.game.status()).tag === 'Online';
      const players = online ? await this.wiring.game.getActivePlayers() : [];
      await this.wiring.publisher.publish(this.wiring.serverId, { online, players });
    } catch {
      // best-effort observability sidecar: swallow and let the next poll try again.
    }
  }
}

export interface RunAgentOptions {
  pollIntervalMs: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  heartbeat?: HeartbeatWiring; // omitted in a local/no-GCS smoke run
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
  // The watch target is the engine, optionally decorated to also publish a heartbeat each poll. The
  // stop-condition still reads the engine's state directly (the decorator only wraps the poll cycle).
  const target: Pollable = opts.heartbeat ? new HeartbeatPublishingPoll(engine, opts.heartbeat) : engine;
  await runWatch(target, {
    pollIntervalMs: opts.pollIntervalMs,
    ...(opts.now !== undefined ? { now: opts.now } : {}),
    ...(opts.sleep !== undefined ? { sleep: opts.sleep } : {}),
    shouldContinue: () => isWatching(engine.currentState.tag),
  });
  // Stop our own VM. Idempotent: a forced-unreachable path may have already stopped it via the engine.
  await compute.powerOff(self);
}
