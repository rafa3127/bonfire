# 🔥 Bonfire

**A generic platform to spin up dedicated video-game servers on demand and shut them down by
themselves when nobody is playing — so you pay only for what you use.**

Bonfire is built on **hexagonal architecture** so that the three things that usually get hard-wired
into a hosting setup — the **game**, the **cloud infrastructure**, and the **communication channel** —
are interchangeable adapters behind stable ports. The reference deployment runs **Palworld** and
**Astroneer** on Google Cloud, driven from **Discord**, and shuts itself off after a configurable idle
window.

> Domain language is themed after *Dark Souls*: **`kindle`** = turn on, **`rest`** = turn off.
> A server's life cycle is `DARK → KINDLING → LIT → EMBERS → DARK`.

---

## Table of contents

1. [What Bonfire is](#1--what-bonfire-is-general-description)
2. [Tech stack](#2--tech-stack)
3. [Architecture & patterns](#3--architecture--patterns)
4. [Project structure](#4--project-structure)
5. [Documentation map — how to navigate `docs/`](#5--documentation-map--how-to-navigate-docs)
6. [Installation & running](#6--installation--running)
7. [Main features](#7--main-features)
8. [Deployment](#8--deployment)
9. [Access / test usage](#9--access--test-usage)
10. [Testing](#10--testing)
11. [Project status](#11--project-status)

---

## 1 · What Bonfire is (general description)

Hosting a dedicated game server for a group of friends has two bad options: a **fixed 24/7 VPS** (you
pay even when nobody plays, and it stays on out of forgetfulness), or **setting it up by hand every
time** (friction that kills the urge to play).

**Bonfire** is a third option: anyone in the group **turns the server on on demand** (`kindle`) from a
channel they already use (Discord), plays, and the server **turns itself off** (`rest`) once it detects
that no one has been playing for a while. You pay only for what you use, with no manual supervision —
and, when fully idle, it can **hibernate** (archive the world to cloud storage and destroy the VM) so
the idle cost is essentially zero.

The deeper goal is **interchangeability**: game, infrastructure, and communication channel are **ports**
with multiple **adapters**, so swapping any one of them never touches the domain. That thesis is proven
by running a *second, deliberately different* game (Astroneer, a Windows-only server under Wine with a
proprietary TCP console) through the same domain, writing only one new adapter.

Full rationale, product requirements and non-goals: [`docs/00-vision.md`](docs/00-vision.md).

## 2 · Tech stack

| Area | Choice |
|------|--------|
| Language | **TypeScript** (strict), **ESM-only** (NodeNext, `.js` relative imports) |
| Runtime | **Node.js 24** |
| Monorepo | **pnpm workspaces** + TypeScript **project references** (`tsc -b`), app bundling with **tsup** |
| Testing | **Vitest** (unit + integration projects), **v8** coverage with a **100 %** gate on the domain |
| Validation | **zod** (only at the boundary) |
| CLI | **commander** |
| Containers | **dockerode** (local Docker) |
| Game control | **rcon-client** + REST `fetch` (Palworld); raw TCP console (Astroneer) |
| Cloud | **Google Cloud**: Compute Engine (COS VMs), Cloud Run, Cloud Storage, Cloud Scheduler, Artifact Registry |
| IaC | **Terraform** (remote state in GCS) |
| Logging | **pino** |

Decision record: [`docs/decisions/0003-tech-stack.md`](docs/decisions/0003-tech-stack.md).

## 3 · Architecture & patterns

Bonfire is a study in a few deliberately-applied patterns. Each is recorded as an ADR under
[`docs/decisions/`](docs/decisions/) — start with the [ADR index](docs/decisions/README.md).

- **Hexagonal architecture (ports & adapters)** — the dependency rule is one-way:
  `apps → adapters → core`, never the reverse. `core` imports **nothing external** (no adapters, no
  `node:*` I/O, no timers); a lint rule enforces it. Design and the full port signatures:
  [`docs/01-architecture.md`](docs/01-architecture.md) · ADR
  [0002](docs/decisions/0002-hexagonal-architecture.md).

- **Functional core, imperative shell** — the domain is a **pure, total** reducer
  `reduce(state, event, cfg) → { state, commands }`. It never reads the clock and never performs I/O;
  time enters as **data** (`Date`, `elapsedIdleMs`) and effects leave as **commands** that the shell
  executes by calling ports. The executable specification of that state machine lives in
  [`docs/03-domain-spec.md`](docs/03-domain-spec.md).

- **Command execution in a core use-case** — commands returned by `reduce` are interpreted by a small
  `executeCommands` + `RuntimeContext` in `core`, so an effect that crosses two ports (e.g. clean
  shutdown = `save → confirm → shutdown → powerOff`) is orchestrated in the domain, not scattered in the
  shell. ADR [0004](docs/decisions/0004-command-execution-in-core.md).

- **Every port has ≥ 2 implementations** — a real one and a fake one — and both are verified by the
  **same reusable contract test** (in `packages/test-support`). This keeps the abstraction honest: the
  contract runs against the fake in the unit suite and against the real adapter (Docker / GCE / GCS) in
  the integration suite.

- **Decoupled persistence (warm/cold tiering)** — an `ArchivePort` stores the world as a portable
  tarball, so *state durability* is separated from *compute lifecycle*; this is what lets a fully-idle
  server hibernate to near-zero cost and wake with the world intact. ADR
  [0006](docs/decisions/0006-decoupled-persistence-archive-port.md).

- **Two-plane cloud control plane** — power-on (`kindle`/`wake`) is an **external, request-driven**
  service that scales to zero (the Discord front door on Cloud Run); idle-watch (`rest`/`hibernate`) is a
  **self-timed agent inside the VM** that lives and dies with the server. ADRs
  [0008](docs/decisions/0008-cloud-runtime-topology-and-control-plane.md) ·
  [0010](docs/decisions/0010-control-plane-realization.md) ·
  [0012](docs/decisions/0012-communication-control-plane-topology.md).

- **Spec-Driven Development (SDD)** — the spec comes first (`docs/`), tests are derived from it, and
  code implements the spec until the tests pass. If reality forces a design change, the **spec/ADR is
  updated first**, then the code. Non-trivial decisions are always captured as an ADR.

Domain vocabulary (kindle, rest, lit, embers, dark, dousing…): [`docs/glossary.md`](docs/glossary.md).

## 4 · Project structure

A pnpm monorepo. The one-way dependency rule (`apps → adapters → core`) is mirrored by the folder
layout.

```
packages/
  core/                 Domain + ports. ZERO external deps, no I/O, no timers (the hexagon's center).
  heartbeat/            Shared HeartbeatPort (player-status signal, GCS-backed in the cloud).
  runtime/              WatchEngine + runWatch — the port-agnostic idle-watch loop (imperative shell).
  watchdog/             Pure sweep policy for the cloud leak/idle backstop.
  test-support/         Fakes + reusable port contract suites (run against fake AND real adapters).
  adapters/
    compute-docker/     ComputePort over local Docker (dockerode).
    compute-gce/        ComputePort over Google Compute Engine (hot + cold lifecycle).
    archive-local/      ArchivePort on the local filesystem.
    archive-gcs/        ArchivePort on a Cloud Storage bucket.
    heartbeat-gcs/      HeartbeatPort published/read via a GCS object.
    comms-console/      Console communicator (local dev).
    comms-discord/      Discord front door: notifier + two-tier slash-command handler.
    game-palworld/      GameServerPort for Palworld (REST + RCON).
    game-astroneer/     GameServerPort for Astroneer (proprietary TCP console).

apps/                   Thin composition roots (wiring + CLI + time loop):
  palworld-local/         Local vertical slice (Docker + CLI): the whole loop without the cloud.
  astroneer-local/        Structural sibling for Astroneer — the "proven abstraction" (ADR 0017).
  palworld-gce/           Cloud composition root (external kindle/wake/hibernate).
  palworld-gce-agent/     In-VM idle-watch agent (self-stop on idle).
  astroneer-gce-agent/    Astroneer flavor of the in-VM agent.
  palworld-discord-local/ Discord-driven slice over local Docker (dev proof of the front door).
  palworld-discord-gce/   The cloud Discord front door (multi-game, Cloud Run).
  bonfire-watchdog/       Cloud Scheduler → Cloud Run sweep (idle/leak backstop).

docs/                   Specs, architecture, roadmap, ADRs (see the map in section 5).
infra/                  Terraform: reusable modules composed by per-deployment composition roots (ADR 0015).
```

## 5 · Documentation map — how to navigate `docs/`

The design is documented spec-first. If you are reviewing this project, read in this order:

| Read | File | What you get |
|------|------|--------------|
| 1 | [`docs/00-vision.md`](docs/00-vision.md) | The *why*: problem, solution, product requirements, non-goals. |
| 2 | [`docs/01-architecture.md`](docs/01-architecture.md) | The hexagon on one screen: layers, ports, TypeScript signatures, dependency rules. |
| 3 | [`docs/03-domain-spec.md`](docs/03-domain-spec.md) | The **executable spec**: the state machine + the inactivity policy the domain implements. |
| 4 | [`docs/02-roadmap.md`](docs/02-roadmap.md) | Milestones 0–6 and their status (what was built and verified, and when). |
| 5 | [`docs/decisions/`](docs/decisions/) | The **ADRs** — the reasoning behind every non-trivial choice. Start at the [index](docs/decisions/README.md). |
| ref | [`docs/glossary.md`](docs/glossary.md) | Vocabulary (kindle/rest/lit/embers/dark…). |
| ref | [`docs/phases/`](docs/phases/) | Per-milestone build checklists (incl. the Astroneer proof, `hito-6-second-game.md`). |
| ref | [`docs/validation/`](docs/validation/) | Live-run runbooks for the cloud milestones (what was executed against real GCP). |
| build | [`docs/guides/`](docs/guides/) | **How-to guides for builders**: [writing a new adapter](docs/guides/adapter-authoring.md) and [wiring a composition root](docs/guides/composition-root.md). |

**Tip:** the ADRs are the most valuable read — they capture *context → decision → alternatives →
consequences* for each design turn, and later ADRs explicitly refine earlier ones.

**If you are here to _build_** (add a game, a cloud backend, a channel), the on-ramp is:
[`docs/guides/adapter-authoring.md`](docs/guides/adapter-authoring.md) → then
[`docs/guides/composition-root.md`](docs/guides/composition-root.md). To change the domain itself, follow
the SDD checklist at the end of [`docs/03-domain-spec.md`](docs/03-domain-spec.md).

## 6 · Installation & running

### Prerequisites

- **Node.js 24** and **pnpm** (`corepack enable pnpm`).
- **Docker Desktop** with the WSL2 backend (for the local slices and the integration tests).
  On Windows, `%USERPROFILE%\.wslconfig` should set `memory=16GB` and `networkingMode=mirrored`
  (the latter is what makes Palworld's UDP `8211` reachable from the client).
- (Cloud only) the `gcloud` CLI + a GCP project, and Terraform. Not needed to evaluate the local slice.

### Install, build, test

```bash
corepack enable pnpm
pnpm install
pnpm -r build            # tsc -b across the whole monorepo

pnpm test                # unit tests (fast, no Docker)
pnpm test:coverage       # unit + the 100% coverage gate (core + mockable adapters)
pnpm test:integration    # integration tests (requires Docker running)
```

### Run the local vertical slice (no cloud, no credentials)

The self-contained way to see Bonfire work end-to-end is the local Palworld slice: it brings up the
container, watches for players, and shuts itself off when idle — all on your machine.

```bash
# 1. Provide dev-only secrets: copy the template and set ADMIN_PASSWORD.
cp apps/palworld-local/.env.example apps/palworld-local/.env

# 2. Build, then drive the CLI (verbs: kindle | watch | hibernate | wake | destroy).
pnpm -r build
node --env-file=apps/palworld-local/.env apps/palworld-local/dist/main.js kindle palworld
node --env-file=apps/palworld-local/.env apps/palworld-local/dist/main.js watch   palworld
```

`kindle` brings the container up; `watch` polls for players and triggers the automatic `rest` when the
server has been idle past the grace. The `.env` is gitignored (dev-only secrets); the committed
`.env.example` is the template. The Astroneer sibling lives in `apps/astroneer-local` (same verbs).

## 7 · Main features

- **On-demand power** — `kindle` a game server from Discord (or the CLI); it comes up in the cloud (or
  local Docker) on demand.
- **Automatic shutdown** — an idle watcher polls for players and, after a configurable grace, the server
  **rests** by itself. No player ever has to remember to turn it off.
- **Hibernate / wake** — a fully-idle server can archive its world to cloud storage and destroy the VM
  (idle cost ≈ zero), then restore the world byte-intact on the next wake.
- **Discord front door** — a two-tier slash-command surface: a gamer tier
  (`/bonfire light | status | who | help`) and an admin tier
  (`/bonfire-admin kindle | wake | rest | hibernate | destroy`), separated by namespace and Discord
  permissions.
- **Multi-game, one front door** — a single Cloud Run service routes Palworld and Astroneer by Discord
  channel (ADR [0019](docs/decisions/0019-multi-game-front-door.md)).
- **Idle/leak watchdog** — a low-frequency Cloud Scheduler sweep catches an orphaned VM if the in-VM
  watcher ever dies (defence in depth over the control plane).
- **Interchangeable by design** — swapping game / infra / channel is writing a new adapter, not touching
  the domain. Proven by integrating **Astroneer** as one new adapter (ADR
  [0017](docs/decisions/0017-second-game-astroneer.md)).

## 8 · Deployment

Provisioning is **Terraform** with remote state in GCS. `infra/` is organized as reusable **modules**
(platform / watchdog / discord-frontdoor) composed by per-deployment **composition roots**, one Terraform
state per deployment (ADR [0015](docs/decisions/0015-deployment-composition-roots.md)). The reference
deployment runs on Google Cloud (Compute Engine COS VMs for the game, Cloud Run for the front door and
the watchdog, Cloud Storage for saves and heartbeats).

Because Bonfire is driven from **Discord** (not a public web URL), the clearest way to see the deployed
system in action is the demo video below.

- 🔗 **Live demo / walkthrough video:** _`<TODO: add public URL>`_
- 🔗 **Presentation slides:** _`<TODO: add public URL>`_

## 9 · Access / test usage

Bonfire has **no traditional web login** — there is no username/password form. Access happens two ways:

- **Evaluate locally (recommended, zero setup beyond Docker):** run the local vertical slice in
  [section 6](#6--installation--running). It exercises the full domain (kindle → play → auto-rest →
  hibernate → wake) without any cloud account or credentials.
- **The live cloud version** is operated from a Discord server via the `/bonfire` slash commands. Player
  status is gated by Discord permissions (gamer vs admin tiers). The demo video shows this end to end.

> For reviewers who need to drive the live Discord bot directly, request access to the demo Discord
> server — _`<TODO: invite link / contact>`_.

## 10 · Testing

Testing is a first-class requirement, not an afterthought:

- The **domain (`core`) and the reusable port contracts** are held at **100 % coverage** — enforced by a
  Vitest v8 threshold gate in `pnpm test:coverage`. Mockable adapters (those with a substitutable
  collaborator) are unit-tested to 100 % too.
- **Contract tests** live in `packages/test-support` and run against **both** the fake and the real
  adapter, so the abstraction can't silently drift.
- **Non-mockable real I/O** (Docker, RCON, GCE, GCS) is covered by **integration tests**
  (`pnpm test:integration`), kept in a separate Vitest project so they never block the fast unit loop.

## 11 · Project status

Milestones 0–5 are built and verified live; Milestone 6 (the second game, Astroneer) proved the
hexagonal thesis end to end in the cloud. See [`docs/02-roadmap.md`](docs/02-roadmap.md) for the full
milestone table and [`docs/decisions/README.md`](docs/decisions/README.md) for the decision history.

---

<sub>Built as a Trabajo de Fin de Máster. Domain theme and naming: see
[`docs/decisions/0001-naming-and-domain-language.md`](docs/decisions/0001-naming-and-domain-language.md).</sub>
