// Session state machine: the discriminated unions of the domain. Pure data.
// Source of truth: docs/03-domain-spec.md (Types section). User-facing states are
// DARK -> KINDLING -> LIT -> EMBERS -> DARK; DOUSING is a transient sub-state (clean
// shutdown in progress) modeled explicitly to handle the timeout to forced PowerOff.

import type { DomainNotification } from './notifications.js';

export type SessionState =
  | { tag: 'Dark' }
  | { tag: 'Kindling'; since: Date }
  | { tag: 'Lit'; players: number; lastSeenActive: Date; unreachableSince?: Date }
  | { tag: 'Embers'; emberSince: Date; players: number; unreachableSince?: Date } // players always 0 (invariant 3)
  | { tag: 'Dousing'; since: Date; reason: 'idle' | 'operator' };

// `unreachableSince` (Lit/Embers only): set when the game server first stops responding mid-session,
// cleared on the next successful observation. Absent = reachable. Drives the unreachable grace ->
// forced PowerOff (a save against a dead server is impossible). See docs/03-domain-spec.md + ADR 0005.

// Every event carries `at: Date` so time enters `reduce` as data, never as a timer.
export type SessionEvent =
  | { tag: 'Kindle'; at: Date }
  | { tag: 'Rest'; at: Date }
  | { tag: 'Provisioned'; at: Date }
  | { tag: 'PoweredOff'; at: Date }
  | { tag: 'PlayersObserved'; count: number; at: Date }
  | { tag: 'Unreachable'; at: Date } // the game server did not respond this poll
  | { tag: 'Tick'; at: Date };

// Effects. `reduce` is pure: it does not execute these — it returns them for the shell to run
// by calling the ports (Provision/PowerOn -> ComputePort, SaveAndShutdown -> GameServerPort, etc).
export type SessionCommand =
  | { tag: 'Provision' }
  | { tag: 'PowerOn' }
  | { tag: 'QueryPlayers' }
  | { tag: 'SaveAndShutdown'; graceSeconds: number }
  | { tag: 'PowerOff'; forced: boolean }
  | { tag: 'Notify'; notification: DomainNotification };

export interface SessionConfig {
  emberGraceMs: number; // time with 0 players in Embers before shutting down
  kindleTimeoutMs: number; // max time in Kindling before declaring failure
  dousingTimeoutMs: number; // max time waiting for PoweredOff before forced PowerOff
  unreachableGraceMs: number; // max a live session (Lit/Embers) tolerates an unreachable server
  defaultGraceSeconds: number; // in-game grace passed to SaveAndShutdown
}

export interface ReduceResult {
  state: SessionState;
  commands: SessionCommand[];
}
