# 02 — Roadmap

| Milestone | Goal | Cloud | Status |
|------|----------|------|--------|
| **0** | Monorepo scaffolding + SDD docs | No | ✅ Done |
| **1** | **Local vertical slice**: `core` + 3 real adapters + CLI + auto-rest against Palworld in local Docker | No | ✅ Done (auto-rest verified E2E; 100% coverage gate wired) |
| **2** | Harden the domain: timeouts, escalation to forced power-off, failure handling | No | ✅ Done (unreachable grace + shell resilience; forced-kill verified vs real Docker) |
| **2.5** | Decoupled persistence (local): `ArchivePort` + `LocalArchive` + `ComputePort.{destroy,exportState,importState}` + `hibernate`/`wake` use-cases + CLI — all local, no cloud | No | ✅ Done (round-trip verified vs real Docker; gate 100%) |
| 3 | Cloud — compute **and** archive: `compute-gce` + `archive-gcs` + control plane on Cloud Run + HTTP trigger | GCP | Pending |
| 4 | `comms-discord` (slash commands kindle/rest/status) | — | Pending |
| 5 | IaC (Terraform or Pulumi-TS, decided here) + Cloud Scheduler watchdog | GCP | Pending |
| 6 | 2nd game (**to be defined**) to *prove* the abstraction is real | — | Pending |

## Milestone 0 — Scaffolding + docs

Output: a repo that **compiles empty** (`tsc -b` and `vitest` green with no tests yet) and complete
documentation. Details in `phases/hito-0-scaffolding.md`.

## Milestone 1 — Local vertical slice

`bonfire kindle palworld` brings up the container; `watch` queries players and shuts off by itself when
there is no one for N minutes — all local. It is the proof that the architecture (3 ports +
auto-rest) works end-to-end without the cloud. Details in `phases/hito-1-vertical-slice.md`.

## Milestone 2.5 — Decoupled persistence (local)

Separates **state durability** from **compute lifecycle** so the saved world is a portable artifact,
not something welded to one backend's disk. Introduces `ArchivePort` (a blob store) and grows
`ComputePort` with `destroy`/`exportState`/`importState`; the `hibernate`/`wake` use-cases (in `core`)
orchestrate game + compute + archive in a consistent order. Built and verified **entirely local**
(Docker + `LocalArchive`): you can hibernate a local server to a local archive and wake it, save
intact — before spending a cent in the cloud. Design recorded in ADR 0006. Why it precedes the cloud:
a stopped cloud VM still bills for its disk; the abstraction proven here is what lets Milestone 3
reach near-zero idle cost. `destroy` also lands here as a dev cost-safety teardown.

## Criterion for "proven abstraction" (Milestone 6)

The hexagonal approach is considered validated when a **second game** (to be defined) is integrated
by writing only a new `GameServerPort` adapter, without touching `core` or the other adapters.
Typical candidates: Minecraft (lightweight, TCP), Valheim, ARK. Chosen when we get there.

## Roadmap principles

- Each milestone delivers something **verifiable** and, except for 0, **executable**.
- The cloud is not touched until the local layers are green (Milestones 0–2.5).
- Non-trivial decisions in each milestone are recorded as **ADRs** under `docs/decisions/`.
