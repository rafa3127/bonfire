---
status: accepted
date: 2026-06-10
---

# ADR 0002 — Hexagonal architecture (functional core, imperative shell)

## Context

A core product requirement (see `docs/00-vision.md`) is explicit: be able to **replicate the
server / deployment / communication structure for any game, deployment form, or communication
channel**. That is a mandate for interchangeability, not an implementation detail.

## Decision

**Hexagonal architecture (ports & adapters)** with **functional core, imperative shell**:

- **`core`** defines 3 ports (`ComputePort`, `GameServerPort`, `CommunicationPort`) + the domain:
  the session state machine via a pure `reduce`, and a pure inactivity policy `evaluateActivity`.
  **Zero external dependencies. No timers** — time enters as data (`Date`, `elapsedIdleMs`).
- **`adapters/*`** — one package per adapter (not a monolithic module), so each composition pulls
  in only its own heavy deps (Docker SDK, RCON, etc.).
- **`apps/*`** — thin composition roots; this is where the wiring, the CLI, and the time loop live.
- Every port is born with **≥2 implementations** (real-local + fake) from day one.

## Alternatives considered

- **A single "implementations" module** — rejected: it drags heavy/incompatible deps into every
  composition even if only one is used. One package per adapter is preferred.
- **Clean architecture in traditional layers** — valid, but hexagonal expresses the
  "swap game/infra/channel" mandate better as explicit ports.
- **Logic with mutable classes that call ports inside their methods** — rejected: it breaks
  purity/testability. A pure reducer + commands interpreted by the shell is used instead.

## Consequences

- The domain is trivially testable (case tables, no fake timers).
- The clean shutdown sequence (save → shutdown → powerOff) lives in a domain use-case because it
  crosses 2 ports; it is not buried in an adapter.
- A lint rule (`no-restricted-imports`) forbids adapter/node deps inside `core`.
- Adding GCP or Discord = writing a new adapter; the domain is not touched.
