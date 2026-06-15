---
status: accepted
date: 2026-06-15
refines: 0004-command-execution-in-core
---

# ADR 0005 — Failure handling: unreachable grace in the domain, port-failure resilience in the shell

## Context

Milestone 1 proved the happy path. Milestone 2 hardens the domain against the non-happy world.
Three real gaps existed:

1. **Server unreachable mid-session.** The shell only emitted `PlayersObserved` when `status()` was
   `Online`. If the game REST died while `Lit`, only `Tick` arrived — a no-op in `Lit` — so the
   session stayed `Lit` forever, burning money. In `Embers` it drifted to a clean `SaveAndShutdown`
   that would fail against a dead server.
2. **A thrown port call killed the whole watcher.** `executeCommands` propagated exceptions up
   through `dispatch` → `poll` → `runWatch`, which rejected and ended the loop. One transient
   `provision`/`getActivePlayers`/`saveAndShutdown` failure stopped everything.
3. **A failed save during clean shutdown** left the container running and the loop dead.

The timeouts the roadmap lists for this milestone (`kindleTimeoutMs`, `dousingTimeoutMs` → forced
`PowerOff`) already shipped in Milestone 1; the substance of Milestone 2 is failure handling.

## Decision

Split by concern, following "functional core, imperative shell":

**A. The decision of *what to do* when the server is unreachable lives in the pure domain.**
- New event `Unreachable{at}`, new config `unreachableGraceMs`, and an optional `unreachableSince`
  field on `Lit`/`Embers` (absent = reachable). First `Unreachable` starts the countdown; the next
  successful `PlayersObserved` clears it; a repeated `Unreachable` does not reset it (stable
  countdown, mirroring the ember countdown).
- `Tick` past `unreachableGraceMs` ⇒ `→ Dark` with a **forced** `PowerOff` + `Notify(Error)`. While
  unreachable, the idle path is suspended in `Embers` so we never emit a `SaveAndShutdown` that is
  doomed to fail (new invariants 7–8). Transient blips inside the grace are tolerated.

**B. The mechanics of surviving a thrown port call live in the shell, with no new domain event.**
- The poll boundary catches any thrown port call, surfaces it via `comms.notify(Error)`, skips the
  poll, and retries on the next tick. Because `reduce` is pure and the shell commits the new state
  *before* running effects, state always progresses; a permanently failing effect still resolves to
  `Dark` via the kindle/dousing/unreachable timeouts. **The poll cadence is the retry** — no
  backoff machinery, no `CommandFailed` domain event.

**C. A failed save is best-effort, then forced.** It is caught (loop survives) and the existing
`dousingTimeoutMs` escalates to a forced `PowerOff`. We accept possible save loss only when the
server is hung past the dousing window — there is no safe alternative against an unresponsive server.

No explicit `Failed` state: any unrecoverable failure ends in `Dark` (the cost goal — money stops)
plus a `Notify(Error)` for visibility.

## Alternatives considered

- **Treat unreachable as "0 players"** → drift to `Embers` and rest normally — rejected: emits a
  `SaveAndShutdown` against a dead server (doomed), and conflates "no one is playing" (save cleanly)
  with "the server is gone" (can't save).
- **Alert-only on unreachable, hold state** — rejected: keeps burning money indefinitely, defeating
  the product's reason to exist.
- **Explicit `Failed` state requiring operator ack** — rejected for now: a state that lingers while
  running costs money; `Dark + Notify(Error)` is the cost-aligned default. Can be revisited if
  diagnosis needs it.
- **Bounded retry with backoff per critical command + a `CommandFailed` event** — rejected as
  over-engineering for this milestone: the periodic poll already provides retry, and the timeouts
  already provide escalation. Revisit if real operation shows transient failures need faster recovery
  than one poll interval.
- **Catch inside `executeCommands` (core)** — rejected: swallowing effects' errors in the core
  interpreter hides them from the orchestration and muddies the pure-ish use-case; resilience is a
  shell responsibility (it owns the clock, the loop, and `comms`).

## Consequences

- `core` gains `Unreachable`, `unreachableGraceMs`, and `unreachableSince` on `Lit`/`Embers`;
  `reduce` stays pure and total; domain tests cover the new rows → the 100% gate holds.
- The shell (`WatchEngine`) emits `Unreachable` when `status()` is not `Online` and wraps each poll
  in a try/catch that notifies and continues. `SessionConfig` parsing (`config.ts`, zod) gains
  `unreachableGraceMs` (env `UNREACHABLE_GRACE_MS`).
- Every existing `SessionConfig` construction must supply `unreachableGraceMs` (compile-time forced).
- A permanently broken server self-heals to `Dark` within at most one of the configured grace
  windows, instead of hanging or crashing the watcher.
