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

## Types

```ts
export type SessionState =
  | { tag: 'Dark' }
  | { tag: 'Kindling'; since: Date }
  | { tag: 'Lit'; players: number; lastSeenActive: Date }
  | { tag: 'Embers'; emberSince: Date; players: number }      // players always 0 here
  | { tag: 'Dousing'; since: Date; reason: 'idle' | 'operator' };

export type SessionEvent =                                     // all carry `at: Date`
  | { tag: 'Kindle'; at: Date }
  | { tag: 'Rest'; at: Date }
  | { tag: 'Provisioned'; at: Date }
  | { tag: 'PoweredOff'; at: Date }
  | { tag: 'PlayersObserved'; count: number; at: Date }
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
| `Rest` | `→ Dark; [PowerOff{forced:false}, Notify(GoingDark operator), Notify(Kindling→Dark)]` |
| `PoweredOff` | `→ Dark; [Notify(Kindling→Dark)]` |

> In Kindling there is not yet a loaded world with players → the `Rest` does not require `SaveAndShutdown`.

### Lit{players, lastSeenActive}
| Event | Result |
|--------|-----------|
| `PlayersObserved{count>0, at}` | `→ Lit{players:count, lastSeenActive:at}; [PlayersUpdate if count changed]` |
| `PlayersObserved{count==0, at}` | `→ Embers{emberSince:at, players:0}; [Notify(Lit→Embers)]` |
| `Rest{at}` | `→ Dousing{since:at, reason:'operator'}; [SaveAndShutdown(defaultGraceSeconds), Notify(GoingDark operator), Notify(Lit→Dousing)]` |
| `Tick` | no-op (there are players) |

### Embers{emberSince, players:0}
| Event | Result |
|--------|-----------|
| `PlayersObserved{count>0, at}` | `→ Lit{players:count, lastSeenActive:at}; [Notify(Embers→Lit /*reignite*/), PlayersUpdate]` |
| `PlayersObserved{count==0}` | `→ Embers{emberSince, players:0}; []` (keeps counting; `emberSince` is NOT reset) |
| `Tick{at}` if `at-emberSince ≥ emberGraceMs` | `→ Dousing{since:at, reason:'idle'}; [SaveAndShutdown(defaultGraceSeconds), Notify(GoingDark idle), Notify(Embers→Dousing)]` |
| `Tick{at}` if within grace | no-op |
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
   (no loaded world) or a `PowerOff{forced}` from a timeout.
6. Exhaustive `switch` with `default: never` in each state/event.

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

## Shell responsibility (imperative shell, in `apps/*`)

- Maintains the clock and the **poll loop** (`pollIntervalMs`): calls `getActivePlayers()`,
  builds `PlayersObserved{count, at}` and `Tick{at}`, and passes them to `reduce`.
- Calls `executeCommands` with the commands returned by `reduce`.
- Persists/maintains the current `SessionState` **and** `RuntimeContext` between iterations.

## Minimal test cases (derived)

- Happy cycle: `Dark --Kindle--> Kindling --Provisioned--> (PowerOn) --PlayersObserved(2)--> Lit`.
- Auto-rest: `Lit --PlayersObserved(0)--> Embers --Tick(<grace)--> Embers --Tick(≥grace)--> Dousing --PoweredOff--> Dark`.
- Reignite: `Embers --PlayersObserved(1)--> Lit` (turns back on, without shutting off).
- Manual rest from Lit: emits `SaveAndShutdown` and goes to `Dousing`.
- Kindling timeout: `Tick` past `kindleTimeoutMs` ⇒ `Dark` + `PowerOff{forced}`.
- Dousing timeout: `Tick` past `dousingTimeoutMs` ⇒ `Dark` + `PowerOff{forced}`.
- `evaluateActivity`: full 5-row table.
