# CLAUDE.md — Bonfire 🔥

Guide for working in this repository. Read it before touching code.

## What Bonfire is

A generic platform to **spin up dedicated video-game servers on demand and
shut them down by themselves when there is no activity**, saving cloud cost. Test
case: **Palworld**. The real goal: that **game / infrastructure / communication channel** be
interchangeable pieces via **hexagonal architecture**.

Domain verbs (Dark Souls theme): `kindle` = turn on, `rest` = turn off.
States: `DARK → KINDLING → LIT → EMBERS → DARK`.

## How we work: Spec-Driven Development (SDD)

**Spec first, then code.** The order is:

1. The spec lives in `docs/`. The source of truth for behavior is `docs/03-domain-spec.md`.
2. Tests are derived from the spec (especially the domain ones in `core`).
3. The code implements the spec until the tests pass.
4. If reality forces a design change, **the spec is updated first**, then the code.

Do not write domain code that is not reflected in `docs/03-domain-spec.md`.

## Documentation (map)

| File | Content |
|---------|-----------|
| `docs/00-vision.md` | What Bonfire is and why; product requirements |
| `docs/01-architecture.md` | Hexagonal, layers, ports, TS signatures, dependency rules |
| `docs/02-roadmap.md` | Milestones 0–6 |
| `docs/03-domain-spec.md` | **Executable spec**: state machine + inactivity policy |
| `docs/decisions/` | Architecture Decision Records (ADRs) — the *why* behind non-trivial choices |
| `docs/phases/hito-0-scaffolding.md` | Milestone 0 checklist |
| `docs/phases/hito-1-vertical-slice.md` | Milestone 1 checklist |
| `docs/phases/hito-2.5-decoupled-persistence.md` | Milestone 2.5 checklist (ArchivePort + hibernate/wake) |
| `docs/glossary.md` | Vocabulary (kindle/rest/lit/embers/dark…) |

## Architecture on one screen

```
core  (domain + ports, ZERO external deps, NO timers)
  ▲ apps → adapters → core   (one-way dependency, never the reverse)
adapters/*  (one package per adapter: compute-docker/-gce, game-palworld/-astroneer, comms-console/-discord, archive-local/-gcs, heartbeat-gcs)
  ▲
apps/*  (thin composition roots: wiring + CLI + time loop)
```

- **Functional core, imperative shell.** `reduce(state, event, cfg)` is **pure** and returns
  `{ state, commands }`. Time enters as **data** (`Date`, `elapsedIdleMs`), never as a
  timer inside `core`. Effects come out as **commands** that the shell executes by calling ports.
- Each port has **≥2 implementations** (real-local + fake).

## Golden rules

1. **`core` imports nothing external** (no adapter deps, no `node:*` with I/O, no timers).
   There is a lint rule that forbids it.
2. **Every non-trivial architecture decision → ADR** in `docs/decisions/`, and reflected in
   `docs/01-architecture.md`.
3. **Clean shutdown**: `save → confirm → shutdown(grace) → powerOff`, orchestrated in a
   domain use-case (it crosses 2 ports), with a timeout to forced `powerOff`.
4. **ESM-only**, relative imports with the `.js` extension (NodeNext).

## Testing (first-class requirement)

| Layer | Target |
|------|------|
| Interfaces/contracts (`core`: domain + contract tests) | **100%** |
| Mockable implementations (adapters with a substitutable collaborator) | **100%** unit |
| NON-mockable implementations (real Docker/RCON) | **integration only** (with Docker) |
| Composition (`apps/*`) | as much as reasonable |

The **contract tests** live in `test-support` and run against the fake *and* the real adapter.
Unit by default; integration (requires Docker) in a separate Vitest project/tag.

## Commands (after scaffolding)

```bash
corepack enable pnpm        # enable pnpm
pnpm install
pnpm -r build               # tsc -b across the whole monorepo
pnpm test                   # unit (Vitest)
pnpm test:coverage          # unit + 100% coverage gate (core + mockable adapters)
pnpm test:integration       # integration (requires Docker running)
pnpm --filter palworld-local dev kindle palworld
```

## Stack

Strict TypeScript ESM · pnpm workspaces · tsc project references + tsup (app) · Vitest ·
commander · dockerode · rcon-client + REST `fetch` · zod (boundary) · pino.

## Environment prerequisites (Windows 11)

- Docker Desktop with WSL2 backend, daemon running.
- `%USERPROFILE%\.wslconfig`: `memory=16GB` (minimum) and `networkingMode=mirrored` (key for
  the Palworld client's UDP 8211).
- Node 24, `corepack enable pnpm`, `git init`.
