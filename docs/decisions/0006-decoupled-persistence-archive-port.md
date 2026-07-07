---
status: accepted
date: 2026-06-15
refines: 0002-hexagonal-architecture
---

# ADR 0006 — Decoupled state persistence: an ArchivePort + hibernate/wake use-cases

## Context

A stopped cloud VM still bills for its **persistent disk** (the game install + saves, tens of GB).
For bursty / seasonal use — the project's sweet spot — "off" should mean *near-zero cost*, which
requires deleting the compute entirely. But the world save lives on that compute's disk, **coupling
state durability to compute lifecycle**. The same coupling blocks **migration** (region→region, or
cloud→local): you cannot move a server while its state is welded to one backend's disk.

Today: saves live on the Docker volume / (future) GCE disk; `ComputePort` only starts/stops; there
is no way to fully tear down without losing state.

## Decision

Decouple **state durability** from **compute lifecycle** via warm/cold tiering:

- **Hot**: the live save on the running compute's storage — unchanged (`GameServerPort.saveAndShutdown`
  + the disk).
- **Cold**: the save archived as a **portable tarball** in an abstract blob store — a new
  **`ArchivePort`**.

### D1 — Portable tarball, not a GCE-native snapshot
The archive is a backend-agnostic tarball of the save files. Any compute backend can produce/consume
it, which is what makes migration (GCE→GCE other region, or GCE→Docker local) possible.

### D2 — Port decomposition (ArchivePort dumb, ComputePort grows, orchestration in core)
- `ArchivePort` is a **pure blob store**: `save` / `load` / `exists` / `remove` by id.
- `ComputePort` grows `destroy`, `exportState`, `importState` — only the backend knows how to read
  its own storage (Docker volume vs GCE disk).
- The composition is **core use-cases `hibernate` / `wake`** that drive the ports in order (it
  crosses ports → it lives in `core`, per ADR 0004). Neither archive nor compute knows the other.
- This is the heaviest cost: every `ComputePort` implementation must implement the three new methods.

### D3 — The domain (state machine) does not change
`DARK` stays the user-facing "off". Whether off means *stopped*, *destroyed*, or
*destroyed + archived* is infra **below** `DARK`. `hibernate`/`wake` are **operator actions** outside
the auto-lifecycle; a normal `kindle` after hibernation restores because the executor's `Provision`,
when interpreted, **restores from the archive if one exists** (it queries `compute.getState` +
`archive.exists`). `reduce` stays pure and total; the 100% coverage gate holds.

### D4 — Manual now, automatic later
`hibernate`/`wake`/`destroy` are operator-triggered. **Automatic** archival after prolonged idle is
deferred to Milestone 5 — it needs the clock + externalized session state already deferred there.

### D5 — Consistency by ordering
- `hibernate`: `game.saveAndShutdown` → confirm stopped → `compute.exportState` → `archive.save`
  → `compute.destroy`.
- `wake`: `compute.provision` → `archive.load` → `compute.importState` → `compute.powerOn`.
- Archiving only ever runs against a **stopped** server (else a mid-write, corrupt save) — the same
  discipline as save-before-powerOff (invariant 5).

## Alternatives considered

- **GCE-native disk snapshot as the archive** — rejected: GCP-locked, breaks migration to other
  backends/local. Noted as a possible future performance optimization for the GCE adapter only.
- **Keep `ComputePort` lean, put export/import on a separate `Snapshotter`** — rejected: re-couples
  state movement to a compute-specific collaborator; the natural owner of "read my storage" is the
  compute adapter itself.
- **A new domain state (e.g. `Archived`)** — rejected for now: keeps the machine pure; archival is
  infra below `DARK`; the `wake`/`Provision` path queries the ports instead of carrying it in state.
- **Bundle this wholesale into Milestone 3** — rejected: the abstraction + a local implementation are
  built first (local-before-cloud, Milestone 2.5), then both cloud adapters land together in
  Milestone 3 (so the cloud milestone actually delivers near-zero idle cost, not just stop/start).

## Consequences

- New `ArchivePort` with ≥2 implementations (`LocalArchive` + `GcsArchive`) + `FakeArchive` + a
  reusable contract suite.
- `ComputePort` grows `destroy` / `exportState` / `importState`; `DockerCompute`, `GceCompute` and the
  fakes implement them; the compute contract grows an `export → destroy → provision → import`
  round-trip.
- New `core` use-cases `hibernate` / `wake` (pure orchestration, 100% unit-testable with fakes).
- `core` needs a **node-free `Blob` type** (e.g. `AsyncIterable<Uint8Array>`) so the domain stays
  dependency-free.
- `destroy` doubles as a dev **cost-safety teardown** (nuke), distinct from `hibernate` (archive +
  destroy, reversible via `wake`).
- **Open risk** (out of scope here): `exportState` on a *stopped* GCE VM — reading the disk without a
  live VM — resolved in the GCE adapter's own design (likely shutdown/startup scripts).

---

**Amendment (2026-07-07, found live in the batched cloud run):** `wake`'s order is now
`archive.load → provision → importState → powerOn` — the archive is opened **before** anything is
provisioned. The original order (`provision` first) left an orphaned, RUNNING VM (GCE starts an
instance on insert) whenever the archive was missing: the failed wake had already created compute it
never cleaned up, and the auto-reconciling boot then installed a fresh world on it. Loading first is
the same fail-fast stance `hibernate` already takes with its handle check: never create (or destroy)
anything if a precondition of the restore is missing.
