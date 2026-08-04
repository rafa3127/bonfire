# 03 — Domain spec (executable)

This is the **source of truth for the behavior** of `core`. The domain tests are derived
from here. If the design changes, **this spec is updated first**, then the code.

Principle: **functional core**. `reduce(state, event, cfg)` is **pure** and total. Time enters
as **data** (`at: Date`, derived values like `elapsedIdleMs`), never as a timer. Effects come out
as **commands** that the shell (the app) executes by calling ports.

## Diagram

```
        Kindle                 PlayersObserved(>0)
  DARK ───────► KINDLING ──────────────────────► LIT
   ▲   ◄───────                                   │ │ ▲
   │   PoweredOff/timeout                         │ │ │ PlayersObserved(>0)  (reignite)
   │                                  count==0 ──►│ │ └───────────── EMBERS ◄─┐
   │                                              │ ▼                  │      │ count==0
   │                          Rest (save+shutdown)│ DOUSING ◄──────────┘      │ (keeps counting)
   │                                              ▼  │  Tick: elapsedIdle ≥ emberGraceMs
   └──────────────────── PoweredOff ──────────────  │  ─► (save+shutdown)
                          (or timeout ⇒ forced PowerOff)
```

User-facing states: `DARK → KINDLING → LIT → EMBERS → DARK`. `DOUSING` is a transient
sub-state (clean shutdown in progress) that is modeled explicitly to handle the timeout to
forced `PowerOff`.

Not drawn: from `LIT` or `EMBERS`, if the game server stops responding (`Unreachable`) for longer
than `unreachableGraceMs`, the session escalates straight to `DARK` with a **forced** `PowerOff`
(a clean save is impossible against a dead server) — see the Lit/Embers tables. Port-call failures
do not appear in the machine at all: they are absorbed by the shell and re-tried on the next poll
(see *Shell responsibility* + ADR 0005).

## Types

```ts
export type SessionState =
  | { tag: 'Dark' }
  | { tag: 'Kindling'; since: Date }
  | { tag: 'Lit'; players: number; lastSeenActive: Date; unreachableSince?: Date }
  | { tag: 'Embers'; emberSince: Date; players: number; unreachableSince?: Date } // players always 0 here
  | { tag: 'Dousing'; since: Date; reason: 'idle' | 'operator' };

// `unreachableSince` (Lit/Embers only): set when the game server first stops responding during a
// live session; cleared on the next successful observation. Absent = currently reachable. It drives
// the unreachable grace -> forced PowerOff (a save is impossible against a dead server).

export type SessionEvent =                                     // all carry `at: Date`
  | { tag: 'Kindle'; at: Date }
  | { tag: 'Rest'; at: Date }
  | { tag: 'Provisioned'; at: Date }
  | { tag: 'PoweredOff'; at: Date }
  | { tag: 'PlayersObserved'; count: number; at: Date }
  | { tag: 'Unreachable'; at: Date }                          // server did not respond this poll
  | { tag: 'Tick'; at: Date };

export type SessionCommand =
  | { tag: 'Provision' }
  | { tag: 'PowerOn' }
  | { tag: 'QueryPlayers' }
  | { tag: 'SaveAndShutdown'; graceSeconds: number }
  | { tag: 'PowerOff'; forced: boolean }
  | { tag: 'Notify'; notification: DomainNotification };

export interface SessionConfig {
  emberGraceMs: number;        // time with 0 players in Embers before shutting down
  kindleTimeoutMs: number;     // max in Kindling before declaring failure
  dousingTimeoutMs: number;    // max waiting for PoweredOff before forced PowerOff
  unreachableGraceMs: number;  // max a live session (Lit/Embers) tolerates an unreachable server
  defaultGraceSeconds: number; // in-game grace for SaveAndShutdown
}

export function reduce(
  state: SessionState,
  event: SessionEvent,
  cfg: SessionConfig,
): { state: SessionState; commands: SessionCommand[] };        // PURE and total
```

## Transition table

Notation: `→ State; [commands]`. Events not listed for a state are **no-ops**
(`→ same state; []`). `Notify(X→Y)` abbreviates `Notify(StateChanged from X to Y)`.

### Dark
| Event | Result |
|--------|-----------|
| `Kindle` | `→ Kindling{since:at}; [Provision, Notify(Dark→Kindling)]` |
| (others) | no-op |

### Kindling{since}
| Event | Result |
|--------|-----------|
| `Provisioned` | `→ Kindling{since}; [PowerOn]` |
| `PlayersObserved{count}` | `→ Lit{players:count, lastSeenActive:at}; [Notify(Kindling→Lit), Notify(PlayersUpdate count)]` |
| `Tick{at}` if `at-since > kindleTimeoutMs` | `→ Dark; [PowerOff{forced:true}, Notify(Error 'kindle timeout'), Notify(Kindling→Dark)]` |
| `Tick{at}` if within deadline | no-op |
| `Unreachable` | no-op (still booting; `kindleTimeoutMs` governs a stuck boot) |
| `Rest` | `→ Dark; [PowerOff{forced:false}, Notify(GoingDark operator), Notify(Kindling→Dark)]` |
| `PoweredOff` | `→ Dark; [Notify(Kindling→Dark)]` |

> In Kindling there is not yet a loaded world with players → the `Rest` does not require `SaveAndShutdown`.

### Lit{players, lastSeenActive, unreachableSince?}
| Event | Result |
|--------|-----------|
| `PlayersObserved{count>0, at}` | `→ Lit{players:count, lastSeenActive:at}` (clears `unreachableSince`)`; [PlayersUpdate if count changed]` |
| `PlayersObserved{count==0, at}` | `→ Embers{emberSince:at, players:0}` (clears `unreachableSince`)`; [Notify(Lit→Embers)]` |
| `Unreachable{at}` if `unreachableSince` unset | `→ Lit{players, lastSeenActive, unreachableSince:at}; []` (start the countdown) |
| `Unreachable{at}` if already set | no-op (countdown stable; `unreachableSince` is NOT reset) |
| `Tick{at}` if `unreachableSince` set and `at-unreachableSince ≥ unreachableGraceMs` | `→ Dark; [PowerOff{forced:true}, Notify(Error 'server unreachable'), Notify(Lit→Dark)]` |
| `Tick` otherwise | no-op (players present, or still within unreachable grace) |
| `Rest{at}` | `→ Dousing{since:at, reason:'operator'}; [SaveAndShutdown(defaultGraceSeconds), Notify(GoingDark operator), Notify(Lit→Dousing)]` |

### Embers{emberSince, players:0, unreachableSince?}
Two countdowns run here. The **unreachable** check takes priority: while the server is unreachable
the idle path is suspended (a clean `SaveAndShutdown` would fail), so a sustained-unreachable Embers
escalates to a forced `PowerOff`, never a doomed save.

| Event | Result |
|--------|-----------|
| `PlayersObserved{count>0, at}` | `→ Lit{players:count, lastSeenActive:at}` (clears `unreachableSince`)`; [Notify(Embers→Lit /*reignite*/), PlayersUpdate]` |
| `PlayersObserved{count==0}` | `→ Embers{emberSince, players:0}` (clears `unreachableSince`)`; []` (keeps counting; `emberSince` is NOT reset) |
| `Unreachable{at}` if `unreachableSince` unset | `→ Embers{emberSince, players:0, unreachableSince:at}; []` (start the countdown) |
| `Unreachable{at}` if already set | no-op (countdown stable) |
| `Tick{at}` if `unreachableSince` set and `at-unreachableSince ≥ unreachableGraceMs` | `→ Dark; [PowerOff{forced:true}, Notify(Error 'server unreachable'), Notify(Embers→Dark)]` |
| `Tick{at}` if `unreachableSince` set but within grace | no-op (idle path suspended while unreachable) |
| `Tick{at}` if reachable and `at-emberSince ≥ emberGraceMs` | `→ Dousing{since:at, reason:'idle'}; [SaveAndShutdown(defaultGraceSeconds), Notify(GoingDark idle), Notify(Embers→Dousing)]` |
| `Tick{at}` if reachable and within grace | no-op |
| `Rest{at}` | `→ Dousing{since:at, reason:'operator'}; [SaveAndShutdown(defaultGraceSeconds), Notify(...)]` |

### Dousing{since, reason}
| Event | Result |
|--------|-----------|
| `PoweredOff` | `→ Dark; [Notify(Dousing→Dark)]` |
| `Tick{at}` if `at-since > dousingTimeoutMs` | `→ Dark; [PowerOff{forced:true}, Notify(Error 'forced poweroff'), Notify(Dousing→Dark)]` |
| `Tick{at}` if within deadline | no-op |
| (others) | no-op (shutdown in progress; it is not interrupted) |

## Inactivity policy (pure helper)

`reduce` uses it internally in `Embers`/`Lit`; it is exposed separately for testability.

```ts
export type IdleDecision =
  | { tag: 'StayLit' }
  | { tag: 'GoToEmbers' }
  | { tag: 'StayEmbers'; remainingMs: number }
  | { tag: 'ReturnToLit' }
  | { tag: 'GoDark' };

export function evaluateActivity(input: {
  state: SessionState;
  playerCount: number;
  elapsedIdleMs: number;                 // = at - emberSince (computed by the caller)
  cfg: Pick<SessionConfig, 'emberGraceMs'>;
}): IdleDecision;                         // PURE, no timers
```

| State | playerCount | elapsedIdleMs | Decision |
|--------|-------------|---------------|----------|
| Lit | > 0 | — | `StayLit` |
| Lit | 0 | — | `GoToEmbers` |
| Embers | > 0 | — | `ReturnToLit` |
| Embers | 0 | `< emberGraceMs` | `StayEmbers{remainingMs}` |
| Embers | 0 | `≥ emberGraceMs` | `GoDark` |

## Invariants (the tests must assert them)

1. `reduce` is **total**: for every `(state, event)` it returns a result (never throws).
2. `reduce` is **pure**: same input ⇒ same output; it does not read the clock or do I/O.
3. In `Embers`, `players` is always `0` (if it were > 0 it would already have transitioned to `Lit`).
4. The inactivity countdown **is not reset** while there are still 0 players
   (`emberSince` is stable until leaving Embers).
5. Every shutdown goes through `SaveAndShutdown` **before** `PowerOff`, except from `Kindling`
   (no loaded world) or a `PowerOff{forced}` from a timeout (kindle/dousing) or sustained
   unreachability.
6. Exhaustive `switch` with `default: never` in each state/event.
7. `unreachableSince` (Lit/Embers) is set on the **first** `Unreachable` and cleared by the next
   successful `PlayersObserved`; a repeated `Unreachable` does NOT reset it (the countdown is stable,
   mirroring invariant 4).
8. While `unreachableSince` is set, the session **never** emits `SaveAndShutdown` — a
   sustained-unreachable shutdown is always a forced `PowerOff` (a save against a dead server fails).

## Command execution (core use-case)

`reduce` is pure and only *returns* commands. A `core` use-case interprets them (see ADR 0004):

```ts
export interface RuntimeContext {
  spec: ComputeSpec;        // what to provision (built at the composition root)
  handle?: ComputeHandle;   // set once `Provision` runs; needed by PowerOn/PowerOff
}

export function executeCommands(
  commands: readonly SessionCommand[],
  ports: { compute: ComputePort; game: GameServerPort; comms: CommunicationPort },
  ctx: RuntimeContext,
): Promise<RuntimeContext>;  // runs commands in order, returns the updated context
```

- Maps each command to one port call **in order** (so `SaveAndShutdown` runs before `PowerOff`):
  `Provision`→`compute.provision` (stores the handle in `ctx`), `PowerOn`/`PowerOff`→`compute.*`,
  `SaveAndShutdown`→`game.saveAndShutdown`, `Notify`→`comms.notify`.
- `QueryPlayers` is a **no-op** here: player observation is driven by the poll loop below.
- Infra state (`ComputeHandle`) lives in `RuntimeContext`, never in the pure `SessionState`.

## Hibernation (operator use-cases, outside the state machine — ADR 0006)

`hibernate` / `wake` do **not** add states or events to `reduce`. They are operator-triggered
use-cases that orchestrate `game` + `compute` + `archive` (a stopped server is archived to cheap
storage and the compute is destroyed; `wake` restores it). `DARK` remains the only user-facing "off";
whether off means *stopped*, *destroyed*, or *destroyed + archived* is infra below the machine. A
normal `kindle` after hibernation restores transparently: when the executor interprets `Provision`
it queries `compute.getState` + `archive.exists` and restores from the archive if one is present.
This keeps `reduce` pure, total, and unchanged.

## Shell responsibility (imperative shell, in `apps/*`)

- Maintains the clock and the **poll loop** (`pollIntervalMs`): probes `status()`; if `Online`,
  calls `getActivePlayers()` and builds `PlayersObserved{count, at}`, otherwise builds
  `Unreachable{at}`; always builds `Tick{at}`. Passes them to `reduce`.
- Calls `executeCommands` with the commands returned by `reduce`.
- Persists/maintains the current `SessionState` **and** `RuntimeContext` between iterations.
- **Resilience (the loop never dies):** a thrown port call (a failed `provision`/`powerOn`/
  `saveAndShutdown`/`powerOff`, or a probe that throws) is caught at the poll boundary and surfaced
  via `comms.notify(Error)`; the poll is skipped and **retried on the next tick**. State always
  progresses (committed before the effect runs), so the existing timeouts (kindle/dousing/unreachable)
  guarantee the session eventually resolves to `Dark` even if effects keep failing. No dedicated
  retry/backoff machinery — the poll cadence *is* the retry. See ADR 0005.

## Minimal test cases (derived)

- Happy cycle: `Dark --Kindle--> Kindling --Provisioned--> (PowerOn) --PlayersObserved(2)--> Lit`.
- Auto-rest: `Lit --PlayersObserved(0)--> Embers --Tick(<grace)--> Embers --Tick(≥grace)--> Dousing --PoweredOff--> Dark`.
- Reignite: `Embers --PlayersObserved(1)--> Lit` (turns back on, without shutting off).
- Manual rest from Lit: emits `SaveAndShutdown` and goes to `Dousing`.
- Kindling timeout: `Tick` past `kindleTimeoutMs` ⇒ `Dark` + `PowerOff{forced}`.
- Dousing timeout: `Tick` past `dousingTimeoutMs` ⇒ `Dark` + `PowerOff{forced}`.
- Unreachable in Lit: `Unreachable` starts the countdown; a later `PlayersObserved` clears it;
  `Tick` past `unreachableGraceMs` ⇒ `Dark` + `PowerOff{forced}` and **no** `SaveAndShutdown`.
- Unreachable in Embers: while unreachable the idle path is suspended; `Tick` past
  `unreachableGraceMs` ⇒ forced `PowerOff` to `Dark`; a `PlayersObserved(0)` clears `unreachableSince`
  and resumes the idle countdown.
- Repeated `Unreachable` does not reset `unreachableSince` (invariant 7).
- Kindling ignores `Unreachable` (still booting; governed by `kindleTimeoutMs`).
- `evaluateActivity`: full 5-row table.

## Changing the domain (SDD checklist)

Adding a state, event, or command is a **spec-first** change (`CLAUDE.md` golden rules). Follow the order
— the spec and its tests lead, the code follows:

1. **Update this document first** — the relevant part of the [transition table](#transition-table), the
   [Types](#types), and, if behavior changes, an [invariant](#invariants-the-tests-must-assert-them).
2. **Derive the tests** — add the cases to [Minimal test cases](#minimal-test-cases-derived) and write
   them against `reduce` (it is pure and total, so no mocks: `reduce(state, event, cfg)` → assert
   `{ state, commands }`).
3. **Implement in `reduce`** — keep the `switch` **exhaustive** with a `default: assertNever(x)` so a new
   state/event variant is a compile error, never a silent fallthrough. `reduce` stays pure: no clock, no
   I/O, no throw for a valid pair.
4. **A new command?** Extend `executeCommands` to interpret it, and check whether it needs a **new port
   method**. If it does, that is a port-contract change: update [`01-architecture.md`](01-architecture.md),
   add the method to the port + every adapter + the `Fake`, and grow the shared contract in
   `test-support` (contract-first, in its own commit — see the memory note "contract commit before
   implementation" and the [adapter-authoring guide](guides/adapter-authoring.md)).
5. **Feedback events?** If the command produces a synchronous follow-up the shell must observe (like
   `Provision → Provisioned`), wire it in `WatchEngine`'s feedback mapping, not in `core`.
6. **Verify** — `pnpm test:coverage` keeps the domain at 100 % (the gate will flag any unreached branch).

The whole point of the functional core: a domain change is a **pure, fully-tested** edit before a single
line of I/O moves.
