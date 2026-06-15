# Milestone 2.5 — Decoupled persistence (local)

**Goal:** the world save becomes a portable artifact, decoupled from compute lifecycle. You can
`hibernate` a local server (clean-save → archive → destroy the container) and `wake` it (recreate →
restore → power on) with the save intact — all local (Docker + filesystem archive), no cloud. Design:
ADR 0006.

## Implementation order (SDD: spec → test → code)

### 1. `core` (ports + use-cases)
- [ ] `StateBlob` type (node-free: `AsyncIterable<Uint8Array>`) so `core` stays dependency-free
- [ ] `ArchivePort` interface (`save`/`load`/`exists`/`remove`) + `ArchiveHandle`
- [ ] Grow `ComputePort`: `destroy`, `exportState`, `importState`
- [ ] Use-cases `hibernate` / `wake` (pure orchestration over game + compute + archive, in order) +
      tests with fakes → **100%**
- [ ] `Provision` interpretation in `executeCommands`: restore-if-archived (query `getState` +
      `archive.exists`) — keeps the state machine unchanged (ADR 0006 D3)

### 2. `test-support`
- [ ] `FakeArchive` (in-memory) + grow `FakeCompute` with `destroy`/`exportState`/`importState`
- [ ] `archiveContract` (round-trip save→load, exists, remove) — run against the fake and real adapters
- [ ] Grow `computeContract` with an `export → destroy → provision → import` round-trip (sentinel state)

### 3. Adapters
- [ ] `archive-local` (`LocalArchive`): filesystem blob store. Mockable logic **unit 100%**;
      real FS verified by integration
- [ ] `compute-docker`: `destroy` (remove container + volume), `exportState` (throwaway container tars
      the volume → stream), `importState` (untar into the volume). Pure mapping **unit 100%**; real
      Docker I/O verified by integration (the round-trip contract)

### 4. `apps/palworld-local`
- [ ] CLI commands: `hibernate` / `wake` / `destroy` wired to the use-cases + real adapters
- [ ] Config (zod): archive location (e.g. `ARCHIVE_DIR`) + archive id derivation
- [ ] Coverage gate: add the new mockable code (`core` use-cases, `LocalArchive`, docker mapping) to
      the 100% `include`

## End-to-end verification

**Unit (no Docker):** `hibernate`/`wake` with fakes prove the order + restore-if-archived; the
`archiveContract` passes against `FakeArchive` and `LocalArchive`.

**Integration (with Docker):**
1. `kindle` a local container; write a sentinel into the game volume.
2. `hibernate` → container destroyed, archive present (sentinel inside the blob).
3. `wake` → fresh container, `importState` restores, power on → **sentinel intact**.
4. `destroy` removes container + volume outright (no archive).

## Exit criterion (DoD)

- `hibernate`/`wake` round-trip preserves the save, proven by unit (fakes) **and** Docker integration.
- 100% coverage gate holds (new mockable code included).
- `destroy` gives a clean, dev-safe teardown (zero leftover container/volume).
- The state machine (`reduce`) is unchanged — no new states/events; `kindle` after `hibernate`
  restores transparently.

## Out of scope (deferred)

- Cloud adapters (`GceCompute` export/import/destroy, `GcsArchive`) → Milestone 3.
- Automatic archival by prolonged inactivity → Milestone 5 (needs the clock + session-state store).
- `exportState` mechanics on a stopped cloud VM → the GCE adapter's own design (Milestone 3).
