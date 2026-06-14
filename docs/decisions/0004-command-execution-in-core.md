---
status: accepted
date: 2026-06-14
refines: 0002-hexagonal-architecture
---

# ADR 0004 — Command execution lives in a core use-case (not the shell)

## Context

`reduce` is pure: it returns `SessionCommand[]` but does not run them. Something must interpret
those commands by calling the ports. Two earlier statements disagreed on **where**:

- ADR 0002 and `docs/03-domain-spec.md` (§ *Shell responsibility*) said the **shell** interprets
  the commands.
- The Milestone 1 plan and the testing strategy require **use-cases in `core` that interpret
  commands, unit-tested against fakes → 100%**, and golden rule #3 mandates the clean-shutdown
  sequence be **orchestrated in a domain use-case** (it crosses 2 ports).

There is also a concrete state problem: `ComputePort.provision` returns a `ComputeHandle` that
`powerOn`/`powerOff`/`getState` need later. That handle is **infrastructure state** and does not
belong in the pure `SessionState`. It must be persisted somewhere across loop iterations.

## Decision

**The command interpreter lives in `core` as a use-case** `executeCommands(commands, ports, ctx)`:

- It maps each `SessionCommand` to a single port call, **in order** (so `SaveAndShutdown` runs
  before `PowerOff`).
- Infra state lives in a **`RuntimeContext`** — `{ spec: ComputeSpec; handle?: ComputeHandle }` —
  returned (updated) by `executeCommands` and **persisted by the shell** alongside `SessionState`.
- The shell shrinks to: own the clock + poll loop, build events, call `reduce`, call
  `executeCommands`, and persist `SessionState` + `RuntimeContext`. It no longer contains a
  command-to-port `switch`.

This **refines ADR 0002**: the phrase "commands interpreted by the shell" is superseded — the
shell drives time and persistence; `core` interprets commands.

## Alternatives considered

- **Interpret commands in the shell (`apps/`)** — rejected: pushes orchestration (incl. clean
  shutdown) out of `core`, makes it untestable with fakes, and contradicts golden rule #3 and the
  100% coverage target.
- **Named per-action use-cases** (`KindleSession`/`RestSession`/`GetStatus`) wrapping
  `reduce`+`executeCommands` — deferred, not rejected: `executeCommands` is the minimal shared
  primitive; named entry-points can wrap it later without rework.
- **Carry the `ComputeHandle` inside `SessionState`** — rejected: pollutes the pure domain state
  with infra identifiers. `SessionState` stays about the bonfire lifecycle only.

## Consequences

- `core` owns the interpreter → 100% unit-testable with fake ports (no Docker).
- The shell becomes genuinely thin (clock + persistence + wiring).
- `RuntimeContext` is the home for infra state; the shell threads it through each iteration.
- `QueryPlayers` is a **no-op** in `executeCommands` (player observation is driven by the poll
  loop, which calls `getActivePlayers` directly and feeds `PlayersObserved`); it is kept in the
  command set for forward-compatibility.
