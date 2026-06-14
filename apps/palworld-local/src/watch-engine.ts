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
    while (queue.length > 0) {
      const next = queue.shift();
      if (next === undefined) break;
      const { state, commands } = reduce(this.state, next, this.cfg);
      this.state = state;
      this.ctx = await executeCommands(commands, this.ports, this.ctx);
      queue.push(...feedbackFor(commands, next.at));
    }
  }

  // One poll cycle at time `now`: observe the world, build the events, dispatch them in order.
  async poll(now: Date): Promise<void> {
    for (const event of await this.observe(now)) {
      await this.dispatch(event);
    }
  }

  private async observe(now: Date): Promise<SessionEvent[]> {
    const events: SessionEvent[] = [];
    switch (this.state.tag) {
      case 'Kindling':
      case 'Lit':
      case 'Embers': {
        // Only believe a player count when the server is actually reachable; while it is still
        // booting (Unreachable) we just wait, letting Tick drive the kindle timeout.
        if ((await this.ports.game.status()).tag === 'Online') {
          const players = await this.ports.game.getActivePlayers();
          events.push({ tag: 'PlayersObserved', count: players.length, at: now });
        }
        break;
      }
      case 'Dousing': {
        // Clean shutdown completes when the container has actually stopped on its own.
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
