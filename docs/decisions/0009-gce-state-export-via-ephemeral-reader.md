---
status: accepted
date: 2026-06-29
refines: 0006-decoupled-persistence-archive-port, 0008-cloud-runtime-topology-and-control-plane
---

# ADR 0009 — GCE state export/import via an ephemeral reader VM

## Context

`GceCompute` increment 1 (the instance lifecycle) is implemented and verified against real GCE.
Increment 2 implements `exportState` / `importState` — the cold-tier persistence that the
`hibernate` / `wake` use-cases (ADR 0006) and the GCS bucket (`GcsArchive`) depend on.

ADR 0008 left the concrete export mechanism as "validate empirically" (its open question **(d)**:
`exportState` against a non-running VM). Its narrative answer — *"the VM archives itself alive in the
common path"* — turns out to contradict the implemented core, which this ADR resolves.

**The binding constraint.** The `hibernate` use-case (ADR 0006, already implemented and untouched)
runs **`saveAndShutdown` → `powerOff` → `exportState`**, and the `ComputePort` contract states the
resource must be stopped before export ("no concurrent writes"). So **at export time the VM is always
stopped**; at import time (`wake`: `provision` → `importState` → `powerOn`) it is freshly provisioned
and not yet powered on. A stopped VM cannot `tar` its own disk, and GCE exposes **no API to read a
disk's filesystem without a live instance**. Docker gets this for free (`getArchive`/`putArchive`); GCE
does not.

## Decision

### D1 — Export/import run through a short-lived *reader* VM, not the server (supersedes 0008's "archive alive")
Because the server is stopped at export and pre-`powerOn` at import, `GceCompute` provisions an
ephemeral **`e2-micro` worker** with the data disk attached, mounts it, and moves bytes via `tar`. The
core's stop→export order (ADR 0006) is authoritative and safe, so a separate reader is **required, not
optional**. ADR 0008's "the VM archives itself alive" is corrected on this point: there is no alive
self-archival; export is always against a stopped disk.

### D2 — Bytes flow through `StateBlob` / `ArchivePort`, never compute→GCS directly
The worker streams `tar czf -` over SSH; `exportState` returns that stdout as the `StateBlob`, and the
`hibernate` use-case pipes it into `ArchivePort.save` (`GcsArchive` → bucket). `importState` reverses
it (`StateBlob` → `tar xzf -` on stdin). **`GceCompute` never talks to GCS** — compute and archive stay
orthogonal, so the same `GceCompute` also works with `LocalArchive`. The hexagon holds.

### D3 — The worker's lifetime is bounded by the stream
`StateBlob` is lazy and never buffered (the disk is ~20 GB), so the worker must outlive the stream's
consumption. `exportState` wraps the returned readable to tear the worker down (and detach/clean the
disk) on stream `end`/`error`; `importState` tears down after the extract completes. Teardown is
idempotent and best-effort-on-error, so a failed op cannot silently leak a worker or a half-attached
disk.

### D4 — Disk choreography
A persistent disk is single-writer, so the data disk is detached from the server and attached to the
worker for the operation. **Export:** detach data disk from the (stopped) server → attach to worker
read-only → `tar` out → detach → destroy worker (the server's own `destroy` deletes the disk later).
**Import:** the freshly provisioned server's data disk is empty and unformatted (the server's
self-reconciling startup script normally formats it on first boot, ADR 0008 D2) → detach → attach to
worker → worker `mkfs` + mount + `tar x` → detach → reattach to server → `powerOn` (the startup script
sees a populated filesystem via `blkid` and skips `mkfs`).

### D5 — Ephemeral SSH access
The worker receives a per-operation SSH keypair via instance metadata; `GceCompute` holds the private
key for the duration and execs `tar` over SSH (`ssh2` dependency). Keys are not persisted across
operations.

## Alternatives considered

- **GCE disk snapshots as the cold tier** (the most *direct* option: one API call, no worker, no SSH).
  **Rejected** — a snapshot is a GCE-managed resource, not portable bytes; it bypasses `ArchivePort`
  and the bucket, and re-couples cold storage to GCE, contradicting decoupled persistence (ADR 0006).
  The product decision is hibernate→bucket (a portable tarball). A GCE-native snapshot tier, if ever
  wanted, is a separate ADR.
- **Worker uploads straight to GCS (`gsutil cp`).** Simpler plumbing, **rejected** — it couples
  `GceCompute` to GCS, duplicating `GcsArchive` and breaking the hexagon.
- **SSH into the server VM itself (no worker).** **Rejected** — the server is stopped at export and
  pre-`powerOn` at import; starting it runs the game container (its startup script), i.e. exactly the
  concurrent writer the stop→export order avoids. A dedicated reader sidesteps the race.

## Consequences

- **Correctness over efficiency, first cut.** ~20 GB streams through wherever `hibernate` runs (the
  future control plane). Streamed, not buffered, so memory is bounded; time and egress are real and
  left for later optimization (ADR 0008 already flagged this).
- **New dependency:** `ssh2` (or a `gcloud compute ssh` shell-out) in `compute-gce`.
- **More moving parts:** a worker VM + disk detach/attach per `hibernate`/`wake`, with new failure modes
  (orphan workers, half-detached disks). Teardown robustness (D3) is load-bearing.
- **Verification split** (as in increment 1): the pure piece — the worker's startup-script builder — is
  unit-tested and in the coverage gate; the I/O glue (detach/attach, SSH, streaming, teardown) is
  GCE-only and verified by the batched live run (smoke + sentinel round-trip), not the unit gate.
- The `core` contracts and `hibernate`/`wake` use-cases **do not change**. This is adapter-internal.
