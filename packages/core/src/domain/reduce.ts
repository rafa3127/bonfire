// The session state machine. `reduce(state, event, cfg)` is PURE and TOTAL: same input -> same
// output, never reads the clock, never throws for a valid (state, event), and returns a result for
// every pair. Effects leave as `commands`. Source of truth: docs/03-domain-spec.md (Transition table).

import { evaluateActivity } from './activity.js';
import type { DomainNotification } from './notifications.js';
import type {
  ReduceResult,
  SessionCommand,
  SessionConfig,
  SessionEvent,
  SessionState,
} from './session.js';

type StateOf<T extends SessionState['tag']> = Extract<SessionState, { tag: T }>;

const notify = (notification: DomainNotification): SessionCommand => ({ tag: 'Notify', notification });
const stateChanged = (from: SessionState['tag'], to: SessionState['tag']): SessionCommand =>
  notify({ tag: 'StateChanged', from, to });
const keep = (state: SessionState): ReduceResult => ({ state, commands: [] });

// Sustained unreachability (Lit/Embers): a clean save is impossible against a dead server, so we
// go straight to Dark with a forced PowerOff. Source: docs/03-domain-spec.md (invariants 7-8) + ADR 0005.
const forcedUnreachableShutdown = (from: 'Lit' | 'Embers'): ReduceResult => ({
  state: { tag: 'Dark' },
  commands: [
    { tag: 'PowerOff', forced: true },
    notify({ tag: 'Error', message: 'server unreachable' }),
    stateChanged(from, 'Dark'),
  ],
});

// Unreachable: the state switch is exhaustive. Guards against a future state variant being added
// without a handler — a compile error here, never a runtime path (so totality holds). The whole
// function is ignored so it doesn't count as an uncovered function under the 100% gate.
/* v8 ignore start */
function assertNever(x: never): never {
  throw new Error(`reduce: unhandled state variant ${JSON.stringify(x)}`);
}
/* v8 ignore stop */

export function reduce(state: SessionState, event: SessionEvent, cfg: SessionConfig): ReduceResult {
  switch (state.tag) {
    case 'Dark':
      return reduceDark(state, event);
    case 'Kindling':
      return reduceKindling(state, event, cfg);
    case 'Lit':
      return reduceLit(state, event, cfg);
    case 'Embers':
      return reduceEmbers(state, event, cfg);
    case 'Dousing':
      return reduceDousing(state, event, cfg);
    /* v8 ignore next 2 */
    default:
      return assertNever(state);
  }
}

function reduceDark(state: StateOf<'Dark'>, event: SessionEvent): ReduceResult {
  if (event.tag === 'Kindle') {
    return {
      state: { tag: 'Kindling', since: event.at },
      commands: [{ tag: 'Provision' }, stateChanged('Dark', 'Kindling')],
    };
  }
  return keep(state);
}

function reduceKindling(state: StateOf<'Kindling'>, event: SessionEvent, cfg: SessionConfig): ReduceResult {
  switch (event.tag) {
    case 'Provisioned':
      return { state, commands: [{ tag: 'PowerOn' }] };
    case 'PlayersObserved':
      // First successful observation means the server is reachable -> Lit (regardless of count).
      return {
        state: { tag: 'Lit', players: event.count, lastSeenActive: event.at },
        commands: [stateChanged('Kindling', 'Lit'), notify({ tag: 'PlayersUpdate', count: event.count })],
      };
    case 'Tick':
      if (event.at.getTime() - state.since.getTime() > cfg.kindleTimeoutMs) {
        return {
          state: { tag: 'Dark' },
          commands: [
            { tag: 'PowerOff', forced: true },
            notify({ tag: 'Error', message: 'kindle timeout' }),
            stateChanged('Kindling', 'Dark'),
          ],
        };
      }
      return keep(state);
    case 'Rest':
      // No loaded world yet -> no SaveAndShutdown needed, just power off.
      return {
        state: { tag: 'Dark' },
        commands: [
          { tag: 'PowerOff', forced: false },
          notify({ tag: 'GoingDark', reason: 'operator' }),
          stateChanged('Kindling', 'Dark'),
        ],
      };
    case 'PoweredOff':
      return { state: { tag: 'Dark' }, commands: [stateChanged('Kindling', 'Dark')] };
    default:
      return keep(state);
  }
}

function reduceLit(state: StateOf<'Lit'>, event: SessionEvent, cfg: SessionConfig): ReduceResult {
  switch (event.tag) {
    case 'PlayersObserved': {
      const decision = evaluateActivity({ state, playerCount: event.count, elapsedIdleMs: 0, cfg });
      if (decision.tag === 'GoToEmbers') {
        return {
          state: { tag: 'Embers', emberSince: event.at, players: 0 },
          commands: [stateChanged('Lit', 'Embers')],
        };
      }
      // StayLit: refresh activity (clears unreachableSince) and announce only a changed count.
      const commands: SessionCommand[] =
        event.count === state.players ? [] : [notify({ tag: 'PlayersUpdate', count: event.count })];
      return { state: { tag: 'Lit', players: event.count, lastSeenActive: event.at }, commands };
    }
    case 'Unreachable':
      // Start the countdown on the first miss; a repeated Unreachable does not reset it (invariant 7).
      return state.unreachableSince === undefined
        ? {
            state: { tag: 'Lit', players: state.players, lastSeenActive: state.lastSeenActive, unreachableSince: event.at },
            commands: [],
          }
        : keep(state);
    case 'Tick':
      if (
        state.unreachableSince !== undefined &&
        event.at.getTime() - state.unreachableSince.getTime() >= cfg.unreachableGraceMs
      ) {
        return forcedUnreachableShutdown('Lit');
      }
      return keep(state); // players present, or still within the unreachable grace
    case 'Rest':
      return {
        state: { tag: 'Dousing', since: event.at, reason: 'operator' },
        commands: [
          { tag: 'SaveAndShutdown', graceSeconds: cfg.defaultGraceSeconds },
          notify({ tag: 'GoingDark', reason: 'operator' }),
          stateChanged('Lit', 'Dousing'),
        ],
      };
    default:
      return keep(state);
  }
}

function reduceEmbers(state: StateOf<'Embers'>, event: SessionEvent, cfg: SessionConfig): ReduceResult {
  switch (event.tag) {
    case 'PlayersObserved':
      if (event.count > 0) {
        // Reignite: someone came back before the grace expired (clears unreachableSince).
        return {
          state: { tag: 'Lit', players: event.count, lastSeenActive: event.at },
          commands: [stateChanged('Embers', 'Lit'), notify({ tag: 'PlayersUpdate', count: event.count })],
        };
      }
      // Still 0 players, but the server answered -> reachable: keep counting (emberSince NOT reset,
      // invariant 4) and clear unreachableSince by rebuilding the state without it.
      return keep({ tag: 'Embers', emberSince: state.emberSince, players: 0 });
    case 'Unreachable':
      // Start the countdown on the first miss; a repeated Unreachable does not reset it (invariant 7).
      return state.unreachableSince === undefined
        ? {
            state: { tag: 'Embers', emberSince: state.emberSince, players: 0, unreachableSince: event.at },
            commands: [],
          }
        : keep(state);
    case 'Tick': {
      // The unreachable check takes priority: while unreachable the idle path is suspended so we
      // never emit a doomed SaveAndShutdown (invariant 8).
      if (state.unreachableSince !== undefined) {
        return event.at.getTime() - state.unreachableSince.getTime() >= cfg.unreachableGraceMs
          ? forcedUnreachableShutdown('Embers')
          : keep(state);
      }
      const decision = evaluateActivity({
        state,
        playerCount: 0,
        elapsedIdleMs: event.at.getTime() - state.emberSince.getTime(),
        cfg,
      });
      if (decision.tag === 'GoDark') {
        return {
          state: { tag: 'Dousing', since: event.at, reason: 'idle' },
          commands: [
            { tag: 'SaveAndShutdown', graceSeconds: cfg.defaultGraceSeconds },
            notify({ tag: 'GoingDark', reason: 'idle' }),
            stateChanged('Embers', 'Dousing'),
          ],
        };
      }
      return keep(state); // StayEmbers: still within grace
    }
    case 'Rest':
      return {
        state: { tag: 'Dousing', since: event.at, reason: 'operator' },
        commands: [
          { tag: 'SaveAndShutdown', graceSeconds: cfg.defaultGraceSeconds },
          notify({ tag: 'GoingDark', reason: 'operator' }),
          stateChanged('Embers', 'Dousing'),
        ],
      };
    default:
      return keep(state);
  }
}

function reduceDousing(state: StateOf<'Dousing'>, event: SessionEvent, cfg: SessionConfig): ReduceResult {
  switch (event.tag) {
    case 'PoweredOff':
      return { state: { tag: 'Dark' }, commands: [stateChanged('Dousing', 'Dark')] };
    case 'Tick':
      if (event.at.getTime() - state.since.getTime() > cfg.dousingTimeoutMs) {
        return {
          state: { tag: 'Dark' },
          commands: [
            { tag: 'PowerOff', forced: true },
            notify({ tag: 'Error', message: 'forced poweroff' }),
            stateChanged('Dousing', 'Dark'),
          ],
        };
      }
      return keep(state);
    default:
      return keep(state); // shutdown in progress is not interrupted
  }
}
