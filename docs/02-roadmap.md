# 02 — Roadmap

| Milestone | Goal | Cloud | Status |
|------|----------|------|--------|
| **0** | Monorepo scaffolding + SDD docs | No | ✅ Done |
| **1** | **Local vertical slice**: `core` + 3 real adapters + CLI + auto-rest against Palworld in local Docker | No | ✅ Done (auto-rest verified E2E; 100% coverage gate wired) |
| **2** | Harden the domain: timeouts, escalation to forced power-off, failure handling | No | ✅ Done (unreachable grace + shell resilience; forced-kill verified vs real Docker) |
| **2.5** | Decoupled persistence (local): `ArchivePort` + `LocalArchive` + `ComputePort.{destroy,exportState,importState}` + `hibernate`/`wake` use-cases + CLI — all local, no cloud | No | ✅ Done (round-trip verified vs real Docker; gate 100%) |
| 3 | Cloud — compute **and** archive: `compute-gce` + `archive-gcs` + control plane on Cloud Run + HTTP trigger | GCP | ✅ Done (live cloud round-trip verified; crossplay/Game-Pass join confirmed 2026-07-08) |
| 4 | `comms-discord` (slash commands kindle/rest/status) | — | ✅ Done (live E2E from Discord on Cloud Run: light/status/who/hibernate/wake — ADR 0014) |
| 5 | IaC (Terraform or Pulumi-TS, decided here) + Cloud Scheduler watchdog | GCP | ✅ Done (Terraform ADR 0013/0015; unattended auto-hibernate verified live 2026-07-09; Scenario B leak backstop **deferred** — redundant defense-in-depth, live test consciously aplazado, see hito-5 runbook) |
| 6 | 2nd game (**Astroneer**, ADR 0017) to *prove* the abstraction is real | GCP | ✅ Done (abstraction **proven**: the Astroneer `GameServerPort` adapter runs end-to-end in the cloud — live wake/boot/join, PC + PS5 playable, 2026-08-04. Two general infra bugs surfaced live and fixed contract-first: ADR 0020 idempotent `provision`, ADR 0021 cross-adapter archive layout. **Xbox** can't join a self-hosted server — Microsoft-Preferred-provider policy, a platform limit, not an architecture gap — `phases/hito-6-second-game.md`) |

## Milestone 0 — Scaffolding + docs

Output: a repo that **compiles empty** (`tsc -b` and `vitest` green with no tests yet) and complete
documentation. Details in `phases/hito-0-scaffolding.md`.

## Milestone 1 — Local vertical slice

`bonfire kindle palworld` brings up the container; `watch` queries players and shuts off by itself when
there is no one for N minutes — all local. It is the proof that the architecture (3 ports +
auto-rest) works end-to-end without the cloud. Details in `phases/hito-1-vertical-slice.md`.

## Milestone 2 — Harden the domain

Makes the domain robust to failure before the cloud multiplies the failure modes. Adds an `Unreachable`
event and a configurable grace (`unreachableGraceMs`): a server unreachable past the grace is forced
off **without** a save (a save against a dead server is impossible), and on the shell side the
`WatchEngine` catches every port exception so the watch loop never dies — it just retries next poll.
Design in ADR 0005. Verified by unit/contract tests plus an unreachable→forced-kill integration test
against real Docker.

## Milestone 2.5 — Decoupled persistence (local)

Separates **state durability** from **compute lifecycle** so the saved world is a portable artifact,
not something welded to one backend's disk. Introduces `ArchivePort` (a blob store) and grows
`ComputePort` with `destroy`/`exportState`/`importState`; the `hibernate`/`wake` use-cases (in `core`)
orchestrate game + compute + archive in a consistent order. Built and verified **entirely local**
(Docker + `LocalArchive`): you can hibernate a local server to a local archive and wake it, save
intact — before spending a cent in the cloud. Design recorded in ADR 0006. Why it precedes the cloud:
a stopped cloud VM still bills for its disk; the abstraction proven here is what lets Milestone 3
reach near-zero idle cost. `destroy` also lands here as a dev cost-safety teardown.

## Milestone 3 — Cloud (compute **and** archive on GCP)

Moves both compute and persistence to GCP to reach **near-zero idle cost** — the hexagonal payoff: the
`core` does not change, only the adapters (`GceCompute` + `GcsArchive` replace `DockerCompute` +
`LocalArchive`). A server **kindles** on demand and, when idle, either **rests** (stop the VM; its data
disk persists — cheap) or **hibernates** (archive the world to a bucket, then destroy the VM and disk —
idle cost ~zero), and **wakes** restoring the world intact.

Design recorded in ADR 0007 (cloud topology + control surface), ADR 0008 (runtime topology + two-plane
control plane) and ADR 0009 (state export/import via an ephemeral reader VM). Key shape: one GCP project
= the platform (servers are VM resources, game-agnostic); `GceCompute` implements the **full**
`ComputePort` (hot `kindle`/`rest`, cold `hibernate`/`wake`); a Container-Optimized OS VM runs the
**same container image** with a **separate data disk**; the server address is dynamic, surfaced as
observable `ComputeState` (an ephemeral IP can change on every power-on); a **two-plane control plane**
puts each trigger in its natural home — power-on (`kindle`/`wake`) is an external request-driven service
that scales to zero, idle-watch (`rest`/`hibernate`) is a self-timed mini-service inside the VM.

Built and verified incrementally (real I/O is integration-only, env-gated, like Docker): `GcsArchive`
(verified against a live bucket); `GceCompute` lifecycle (verified against real GCE); `GceCompute`
persistence (`export`/`import` via the reader VM — implemented, verification batched into the live run).
The control plane is realized as ADR 0010 (in-VM auto-rest, external hibernate) + ADR 0011 (agent
deployment, IAM, firewall): the cloud composition root (`palworld-gce`) drives external
`kindle`/`hibernate`/`wake`, and the in-VM idle-watch agent (`palworld-gce-agent`) reuses the same
`WatchEngine` against `localhost`, self-identifies off the metadata server, and self-stops the VM on
idle. The agent ships as a startup-script sidecar container, running under a least-privilege SA.

The **build is complete**; what remains is the **batched cloud execution** (runbook:
`docs/validation/hito-3-cloud-runbook.md`) — build/push the agent image, apply the IAM binding + the
firewall rule, then the end-to-end run. **Done when** a real cloud round-trip holds: `kindle` a Palworld
server on GCE → play → auto-`rest` (in-VM) → re-`kindle`/`wake` with the world intact, REST/RCON private,
idle cost disk-only (≈zero after a manual hibernate). Full auto-hibernate-on-idle is Milestone 5
(ADR 0010 D2).

## Milestone 4 — Discord communicator

The group drives the bonfire from Discord instead of the console — and this milestone realizes the
**external request-driven control plane** that ADR 0010 D3 deferred "until there is an inbound channel
to host." Topology recorded in **ADR 0012**:

- **One external, always-available front door.** Discord delivers to a single endpoint, and `kindle`
  arrives when the server is `DARK` (nothing alive inside it), so the inbound listener is the external
  plane; the in-VM agent stays autonomous (receives no commands).
- **`DiscordComms` is not a streaming `CommunicationPort`.** A scale-to-zero webhook host is
  request/response with no live engine, so the communicator is an **outbound notifier** (`notify` via a
  Discord channel webhook, reusable by the function *and* the in-VM agent) plus a **request/response
  handler** mapping a slash command straight to a use-case. `core` and the port contracts are untouched.
- **Two command tiers, one engine underneath:** a gamer tier (`/bonfire light | status | who | help`,
  intent verbs) and an admin tier (`/bonfire-admin kindle | wake | rest | hibernate | destroy | help`,
  raw mechanism) separated by a distinct namespace **and** Discord permissions. `/light` resolves hot
  vs cold (`powerOn` vs `wake`) itself; each tier's `help` explains its verbs and their guarantees.
- **Firewall-bound capabilities:** player status is served from an **agent-published heartbeat** (REST
  stays private, ADR 0011); graceful rest stays automatic (in-VM), while manual rest is an explicit
  admin force-stop.

Built and tested **locally with fakes** first (the notifier, the handler, the use-case mapping, the
two-tier definitions, the heartbeat port); the live Cloud Function host, the real heartbeat over GCS,
and the Discord app registration are **batched into the cloud run**, like every prior milestone.

Then proven **end-to-end locally** with `apps/palworld-discord-local`: a composition root hosting the
same handler behind a **discord.js gateway** client (no inbound webhook or tunnel needed in dev),
wired to `DockerCompute + LocalArchive`. Real slash commands drove the full lifecycle against a live
local server — kindle, rest, relight, graceful hibernate, and wake-from-archive — including the
two-tier permission gating, a per-tier `help`, and the D6 result flow: an immediate ignition ack on
the interaction, then a "ready to join" announcement posted through the channel webhook once the game
answers (a compute that is `Running` is not yet a joinable game). Locally the game REST is not
firewalled, so player status is probed directly, standing in for the published heartbeat.

The **cloud host** is `apps/palworld-discord-gce`, designed in **ADR 0014**: Cloud Run with a
repo-owned image (ADC credentials in-platform; the wake path needs the gcloud CLI inside the
container, the pattern the watchdog proved), IAM-open but **Ed25519-verified in-app** on every
request (Discord's interactions contract, including PING/PONG), the D6 ack as an immediate DEFERRED
response + a PATCH of the interaction's `@original`, and **cold hibernate semantics** — the game REST
is firewalled and the in-VM agent takes no commands, so `/bonfire-admin hibernate` composes
`coldStore` and trusts the autosave, stated honestly in the reply and help. Its live deployment,
endpoint registration and slash-command registration are batched into the cloud run.

## Milestone 5 — Infrastructure-as-code + idle-leak backstop

Reproducible provisioning (IaC) and a low-frequency Cloud Scheduler watchdog that catches a leaked VM if
the in-VM idle watcher ever dies (an orphan VM = a cost leak) — defence in depth over the control plane.
It also realizes **auto-hibernate-on-idle** (idle cost ≈zero with no operator), the scope ADR 0010 D2
deferred here.

Design recorded in **ADR 0013**: (D1) IaC is **Terraform** with remote state in GCS; (D2) the
**ownership boundary is lifetime** — Terraform owns the *static platform* (APIs, save bucket, VM service
account + least-privilege role, IAM, firewall, watchdog resources), while `palworld-gce` keeps owning the
*ephemeral per-server* VM+disk (created at `kindle`, destroyed at `hibernate`); the hand-created resources
are adopted via `terraform import`, superseding the manual `gcloud` runbook. (D3) the watchdog is a
**Cloud Scheduler → Cloud Run** sweep (new composition root `apps/bonfire-watchdog`) that **composes the
same `core` use-cases + `GceCompute`/`GcsArchive`** — it adds only the sweep *policy*. (D4) two triggers:
`TERMINATED` past a grace → cold-store (export+destroy, idle ≈zero); `RUNNING` + stale heartbeat →
force-stop (the leak backstop). (D5) the **GCS heartbeat** (ADR 0012 D5.1, types-only until now) becomes
real here — a publisher in `palworld-gce-agent` + a GCS-backed `HeartbeatReader`, freshness read from the
GCS object's server-side update time — pulled forward from Milestone 4 because the leak signal needs it.

Built and reviewed dry (Terraform `plan`/`preview` and unit-gated TS); the real `apply` + a live sweep are
**batched and billable**, like every prior cloud milestone.

## Criterion for "proven abstraction" (Milestone 6)

The hexagonal approach is considered validated when a **second game** is integrated by writing only
a new `GameServerPort` adapter, without touching `core` or the other adapters. The game is
**Astroneer** (the group's pick — ADR 0017): a genuinely different specimen — a Windows-only server
under Wine, controlled through a proprietary single-client TCP console instead of REST. Built as
`@bonfire/game-astroneer` (pure parsing + injectable connect-per-command transport, the shared
`gameContract` passing untouched) and `apps/astroneer-local` (a structural sibling of
`palworld-local` — that identity is the proof). Live verification checklist:
`phases/hito-6-second-game.md`.

## Roadmap principles

- Each milestone delivers something **verifiable** and, except for 0, **executable**.
- The cloud is not touched until the local layers are green (Milestones 0–2.5).
- Non-trivial decisions in each milestone are recorded as **ADRs** under `docs/decisions/`.
