// WatchEngine — the imperative shell's driver, minus the clock. It holds the current SessionState
// and RuntimeContext, turns observations into events, runs them through `reduce`, and executes the
// resulting commands via `executeCommands`. Time is injected (every method takes `now`/event.at),
// so the whole kindle -> LIT -> idle -> auto-rest cycle is deterministically testable without
// timers or real adapters. The real timer loop lives in main.ts and just calls `poll(new Date())`.

import {
  executeCommands,
  reduce,
  type ExecutorPorts,
  type RuntimeContext,
  type SessionCommand,
  type SessionConfig,
  type SessionEvent,
  type SessionState,
} from '@bonfire/core';

export class WatchEngine {
  private state: SessionState = { tag: 'Dark' };
  private ctx: RuntimeContext;

  constructor(
    private readonly ports: ExecutorPorts,
    private readonly cfg: SessionConfig,
    spec: RuntimeContext['spec'],
  ) {
    this.ctx = { spec };
  }

  get currentState(): SessionState {
    return this.state;
  }

  get runtimeContext(): RuntimeContext {
    return this.ctx;
  }

  // Process an event and any feedback events it triggers (Provisioned after Provision, PoweredOff
  // after a forced PowerOff), updating state + runtime context.
  async dispatch(event: SessionEvent): Promise<void> {
    const queue: SessionEvent[] = [event];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const { state, commands } = reduce(this.state, next, this.cfg);
      this.state = state;
      this.ctx = await executeCommands(commands, this.ports, this.ctx);
      queue.push(...feedbackFor(commands, next.at));
    }
  }

  // One poll cycle at time `now`: observe the world, build the events, dispatch them in order.
  // Resilience (ADR 0005): the loop must never die. A thrown port call (probe or effect) is caught,
  // surfaced via comms, and retried on the next poll. State always progresses (it is committed
  // before effects run), so the kindle/dousing/unreachable timeouts still resolve the session even
  // if effects keep failing.
  async poll(now: Date): Promise<void> {
    try {
      for (const event of await this.observe(now)) {
        await this.dispatch(event);
      }
    } catch (err) {
      await this.notifyError(err);
    }
  }

  private async notifyError(err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    try {
      await this.ports.comms.notify({ tag: 'Error', message });
    } catch {
      // A failing comms sink must not crash the loop either — drop it and keep polling.
    }
  }

  private async observe(now: Date): Promise<SessionEvent[]> {
    const events: SessionEvent[] = [];
    switch (this.state.tag) {
      case 'Kindling':
      case 'Lit':
      case 'Embers': {
        // Believe a player count only when the server actually answers; otherwise report it as
        // Unreachable so the domain can run its grace (in Kindling that is a no-op — Tick drives the
        // kindle timeout while it boots; in Lit/Embers it arms the unreachable grace).
        if ((await this.ports.game.status()).tag === 'Online') {
          const players = await this.ports.game.getActivePlayers();
          events.push({ tag: 'PlayersObserved', count: players.length, at: now });
        } else {
          events.push({ tag: 'Unreachable', at: now });
        }
        break;
      }
      case 'Dousing': {
        // Clean shutdown completes when the container has actually stopped on its own.
        // Dousing is only ever entered after Kindle has provisioned a handle, so ctx.handle is
        // always present here; the Absent fallback exists only to satisfy the type.
        /* v8 ignore next 3 */
        const computeState = this.ctx.handle
          ? await this.ports.compute.getState(this.ctx.handle)
          : ({ tag: 'Absent' } as const);
        if (computeState.tag === 'Stopped' || computeState.tag === 'Absent') {
          events.push({ tag: 'PoweredOff', at: now });
        }
        break;
      }
      default:
        break; // Dark: nothing to observe
    }
    events.push({ tag: 'Tick', at: now }); // always tick: drives kindle/ember/dousing deadlines
    return events;
  }
}

function feedbackFor(commands: readonly SessionCommand[], at: Date): SessionEvent[] {
  const events: SessionEvent[] = [];
  for (const command of commands) {
    if (command.tag === 'Provision') events.push({ tag: 'Provisioned', at });
    else if (command.tag === 'PowerOff') events.push({ tag: 'PoweredOff', at });
  }
  return events;
}
