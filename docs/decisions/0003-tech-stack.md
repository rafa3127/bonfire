---
status: accepted
date: 2026-06-10
---

# ADR 0003 — Tech stack

## Context

Stack to get Bonfire started. Environment: Node v24, Windows 11 + Docker Desktop/WSL2, 64 GB RAM.
We want a single language end to end (a TypeScript preference), minimal deps in the core, and
honest package boundaries.

## Decision

- **Language**: strict TypeScript (`strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `isolatedModules`). **ESM-only**
  (`"type": "module"`, `module`/`moduleResolution: NodeNext`).
- **Monorepo**: **pnpm workspaces** (its non-flat node_modules prevents `core` from importing
  undeclared deps → a free architecture guardrail).
- **Build**: **tsc project references** (`composite: true`, `tsc -b`) for the libs; **tsup** only
  for the `palworld-local` binary. Node 24 type-stripping for dev/test only, not as the gate.
- **Tests**: **Vitest** (single workspace at the root).
- **CLI**: **commander** (pragmatic for 5 commands: kindle/rest/status/who/watch).
- **Docker**: **dockerode** (typed SDK; no shell-out to `docker`).
- **Game query/control**: **rcon-client** (TCP 25575) + **REST API** via global `fetch`
  (TCP 8212). `gamedig` rejected (read-only, does not control; inconsistent Palworld support).
- **Config**: **zod** at the boundary only (composition root); `.env` via the native `--env-file`.
- **Logging**: **pino** in adapters/apps; `core` does not log (it emits domain events).
- **Palworld image**: `thijsvanloef/palworld-server-docker` (de-facto community image), amd64.

## Alternatives considered

- **Go** for the control plane — rejected: TS gives a single end-to-end language, and we do not
  write the game server itself (it is the studio's binary).
- **Cloud Run for the game server** — rejected: HTTP/request-driven, it does not handle a
  persistent stateful UDP server. The server goes on a VM (Milestone 3); Cloud Run is only for the
  control plane.
- **Windows bind-mount for saves** — rejected: slow IO/corruption on WSL2. A **named Docker
  volume** mounted at `/palworld` is used instead.
- **clipanion / yargs** — clipanion if the command surface grows; yargs rejected (worse TS
  inference).
- **IaC now** — postponed: Terraform vs Pulumi-TS is decided when we reach Milestone 5.

## Consequences

- One-way dependency between layers: `apps → adapters → core`. Never the reverse.
- `ADMIN_PASSWORD` is the single source of truth (container env = the adapter's RCON/REST creds),
  validated once with zod in the composition root.
- Environment prerequisites: Docker Desktop + `.wslconfig` (memory ≥ 16GB, `networkingMode=mirrored`).
- `platform: linux/amd64` pinned (x86-64 binaries; they do not run on ARM without emulation).
