---
status: accepted
date: 2026-06-15
refines: 0002-hexagonal-architecture, 0006-decoupled-persistence-archive-port
---

# ADR 0007 — Cloud topology and the lifecycle control surface

## Context

Milestone 3 moves Bonfire onto a cloud provider (compute **and** archive). Before writing the
`GceCompute` / `GcsArchive` adapters, three design questions had to be settled, because they shape
everything downstream:

1. How do game servers map onto cloud **projects** (the billing/IAM/quota boundary)?
2. On a VM backend, is the lifecycle model *stop/start* or *destroy + archive* — and is it a choice?
3. Which lifecycle operations are exposed to **operators** (via the communicator) versus kept as
   **developer** tools?

This ADR records those decisions. It builds on ADR 0002 (hexagonal: the game is an interchangeable
adapter) and ADR 0006 (decoupled persistence: `ArchivePort` + `hibernate`/`wake`, and the grown
`ComputePort` with `destroy`/`exportState`/`importState`).

## Decision

### D1 — One project = the platform; servers are resources, not projects
A single cloud project hosts **all** game servers as resources (one VM per running server,
distinguished by name / labels / zone) — not one project per server, nor one per game. A cloud
project is a billing/IAM/quota boundary, not a per-server unit; per-server projects would explode
admin overhead and fragment quota for no benefit. The project is named **generically and
game-agnostically**, reflecting that the game is an interchangeable adapter (ADR 0002), not a
property of the platform. The concrete project id / region are **deployment config** (env / future
IaC, Milestone 5), not code and not this ADR.

### D2 — Both lifecycles are first-class; the cloud compute adapter implements the full `ComputePort`
The framing of "stop/start **versus** destroy+archive" as mutually exclusive is **rejected**. The
cloud compute adapter implements the **entire** `ComputePort`, so both lifecycles are available at
once:

- **Hot** (`kindle`/`rest`): `powerOn`/`powerOff` map to **start/stop the instance** — fast cycles,
  but a stopped VM still bills for its disk.
- **Cold** (`wake`/`hibernate`, ADR 0006): `destroy` deletes the instance + disk, the world lives in
  the archive (`GcsArchive`), `provision` + `importState` recreate it — **near-zero idle cost**.

Method mapping on the VM backend:
- `powerOff` → stop instance · `powerOn` → start instance
- `destroy` → delete instance + boot/data disk
- `exportState` → read the world off the disk → portable tarball blob (per ADR 0006 D1)
- `importState` → write the world onto a fresh disk

Which lifecycle is the **default** is policy (D4), not mechanism — so the adapter implements all of it
and lets the policy layer choose.

### D3 — Control surface: the communicator exposes the safe four; `destroy` is a dev/admin escape hatch
The communicator / control plane exposes the full set of **state-preserving** lifecycle operations to
operators: **`kindle`, `rest`, `wake`, `hibernate`**. All four are safe — the world is **never** lost
(`hibernate` archives *before* tearing down; `wake` restores). `destroy` (teardown **without** archive
— the world is lost unless it was archived earlier) is **not** part of the normal communicator flow;
it stays a developer/admin escape hatch (CLI / explicit danger command) for cost-safety when a server
is disposable. This keeps "lose the save" off the happy path.

### D4 — Mechanism vs policy: the automatic path rests; defaults are deferred
Exposing all operations is **mechanism**. *What the automatic idle path does* and *what "off"/"on"
default to* is **policy**, decided later:

- The automatic inactivity path triggers **`rest`** (stop), not `hibernate` — unchanged behavior.
- Whether prolonged idle should escalate to `hibernate`, and whether `kindle` should auto-`wake` from
  an existing archive, are **deferred policy** questions (auto-archival timing was already deferred to
  Milestone 5 in ADR 0006 D4; kindle-auto-restore was deferred in Milestone 2.5).

## Alternatives considered

- **One project per server / per game** — rejected: projects are billing/IAM boundaries; per-server
  fragments quota and multiplies admin overhead, and contradicts the game-as-adapter principle (D1).
- **Pick a single compute model (stop/start XOR destroy+archive)** — rejected: the post-0006
  `ComputePort` already affords both; constraining the adapter to one would forfeit either fast cycles
  or near-zero idle, and the choice is a runtime **policy**, not a build-time one (D2).
- **Expose `destroy` through the communicator** — rejected: it loses the world; far too dangerous for
  the normal operator surface. `hibernate` is the safe equivalent (D3).

## Consequences

- The cloud compute adapter implements the **full** `ComputePort` (start/stop **and**
  destroy/export/import); it is validated by the existing `computeContract` round-trip, now run
  against the cloud backend as an env-gated integration test.
- The control plane / communicator routes **four** operator verbs: `kindle`/`rest` (reduce-driven) and
  `wake`/`hibernate` (the `core` use-cases). `destroy` stays CLI-only.
- The platform is **game-agnostic** at the project level; concrete project id / region live in
  deployment config.

### Still open (resolved in the rest of Milestone 3 design / follow-up ADRs)
- **(a)** Where the watch loop / control plane runs — the clock is continuous, Cloud Run is
  request-driven; this ties into the Milestone 5 watchdog (Cloud Scheduler).
- **(b)** Region / zone selection (latency to players).
- **(c)** Baking a **custom VM image** (game server container preloaded) to keep `wake` latency low.
- **(d)** `exportState` against a non-running VM (reading the disk without a live instance) — carried
  over from ADR 0006's open risk.
