# Milestone 2.5 — Decoupled persistence (local)

**Goal:** the world save becomes a portable artifact, decoupled from compute lifecycle. You can
`hibernate` a local server (clean-save → archive → destroy the container) and `wake` it (recreate →
restore → power on) with the save intact — all local (Docker + filesystem archive), no cloud. Design:
ADR 0006.

## Implementation order (SDD: spec → test → code)

### 1. `core` (ports + use-cases)
- [x] `StateBlob` type (node-free: `AsyncIterable<Uint8Array>`) so `core` stays dependency-free
- [x] `ArchivePort` interface (`save`/`load`/`exists`/`remove`) + `ArchiveHandle`
- [x] Grow `ComputePort`: `destroy`, `exportState`, `importState` (+ `powerOff` now idempotent)
- [x] Use-cases `hibernate` / `wake` (pure orchestration over game + compute + archive, in order) +
      tests with fakes → **100%**
- [~] `Provision` interpretation in `executeCommands`: restore-if-archived — **deferred**: `wake`
      performs the restore explicitly, which suffices for the local CLI. Auto-restore on a plain
      `kindle` is a later convenience.

### 2. `test-support`
- [x] `FakeArchive` (in-memory) + grow `FakeCompute` with `destroy`/`exportState`/`importState`
- [x] `archiveContract` (round-trip save→load, exists, remove, overwrite, idempotent/missing) — runs
      against `FakeArchive` and `LocalArchive`
- [x] Grow `computeContract` with `destroy → Absent`; the full `export → destroy → provision → import`
      round-trip is verified in the compute-docker integration test (sentinel state)

### 3. Adapters
- [x] `archive-local` (`LocalArchive`): filesystem blob store. **Unit 100%** via `archiveContract`
      (temp dir per subject)
- [x] `compute-docker`: `destroy` (remove container + named volumes), `exportState`/`importState`
      (getArchive/putArchive tar streams), idempotent `powerOff`. I/O glue; round-trip **verified by
      integration** vs real Docker

### 4. `apps/palworld-local`
- [x] CLI commands: `hibernate` / `wake` / `destroy` wired to the use-cases + real adapters
- [x] Config (zod): `ARCHIVE_DIR` + archive id derived from the container name
- [x] Coverage gate: added `archive-local` to the 100% `include` (`core` use-cases already covered)

## End-to-end verification

**Unit (no Docker):** `hibernate`/`wake` with fakes prove the order + restore-if-archived; the
`archiveContract` passes against `FakeArchive` and `LocalArchive`.

**Integration (with Docker):**
1. `kindle` a local container; write a sentinel into the game volume.
2. `hibernate` → container destroyed, archive present (sentinel inside the blob).
3. `wake` → fresh container, `importState` restores, power on → **sentinel intact**.
4. `destroy` removes container + volume outright (no archive).

## Exit criterion (DoD) — ✅ met (2026-06-15)

- `hibernate`/`wake` round-trip preserves the save, proven by unit (use-case order + fakes) **and**
  the compute-docker integration round-trip (sentinel survives export → destroy → provision → import).
  ✅
- 100% coverage gate holds (new mockable code — `core` use-cases + `LocalArchive` — included). ✅
- `destroy` gives a clean, dev-safe teardown (idempotent; removes container + named volume). ✅
- The state machine (`reduce`) is unchanged — no new states/events; coming back is an explicit `wake`
  (transparent auto-restore on plain `kindle` deferred). ✅
- Optional: a full `bonfire hibernate → wake` against real Palworld (heavy, like the Milestone 1
  manual E2E) — not run; the mechanics are covered by the Docker round-trip + use-case units.

## Out of scope (deferred)

- Cloud adapters (`GceCompute` export/import/destroy, `GcsArchive`) → Milestone 3.
- Automatic archival by prolonged inactivity → Milestone 5 (needs the clock + session-state store).
- `exportState` mechanics on a stopped cloud VM → the GCE adapter's own design (Milestone 3).
