# Validation — `GceCompute` lifecycle against real GCE

**Date:** 2026-06-29 · **Adapter:** `packages/adapters/compute-gce` · **Design:** ADR 0008 (increment 1)

> **Point-in-time run log — some behavior since superseded.** This records the 2026-06-29 run. Since
> then: `provision` became **idempotent/adoptive** (ADR 0020) and `importState` gained cross-adapter
> archive **un-nesting** (ADR 0021); `exportState`/`importState`, stubs here, were implemented in
> increment 2. Read it as history, not as current behavior.

## Why this exists

`GceCompute` increment 1 (the instance lifecycle: `provision` / `powerOn` / `powerOff` / `getState` /
`destroy`) was written, type-checked, and unit-covered at its pure layer (`mapping.ts`,
`startup-script.ts`) — but it had **never executed against real Google Compute Engine**. The whole
class of behaviour it owns (driving GCE long-running operations, surfacing an instance's external
address, tearing resources down) is I/O glue that a type check and unit tests cannot exercise.

This document records the first live run: what it was, what it found, and what it does and does **not**
prove. The lesson is concrete — *compiles ≠ works*: every defect below passed the build and the 100%
unit gate, and only a real-cloud run surfaced them.

## What was run

The shared `ComputePort` contract battery (`packages/test-support/src/contracts/compute-contract.ts`)
against a real `GceCompute`, via the env-gated integration test
`packages/adapters/compute-gce/src/gce-compute.integration.test.ts`.

The contract provisions a lightweight long-running image (`nginx:alpine`) with a published port, and
asserts the full lifecycle:

| Test | Asserts |
|------|---------|
| `provision yields a usable handle and a non-Absent state` | a real VM + data disk are created |
| `powerOn brings the resource to Running` | start → `Running` |
| `powerOff leaves the resource not Running` | stop → not `Running` |
| `surfaces an address on Running … (ADR 0008)` | `getState` returns `Running.address` = `natIP:port` |
| `destroy removes the resource (getState -> Absent)` | instance + disk deleted → `Absent` |

`exportState` / `importState` are increment-1 stubs, so the contract's persistence round-trip is opted
out via `supportsPersistence: false` (the ephemeral-reader persistence lands in increment 2).

### Prerequisites

1. **Compute Engine API** enabled on the target project.
2. **Application Default Credentials** (`gcloud auth application-default login`) — the Node client
   libraries authenticate via ADC, independent of the `gcloud` CLI session.
3. Environment:
   ```
   BONFIRE_GCE_PROJECT=<project>
   BONFIRE_GCE_ZONE=<zone>          # defaults to us-east1-b; overridable (see Findings #4)
   ```
4. Run: `pnpm vitest run --project integration gce-compute`

> ⚠️ **This creates billable VMs** (an `e2-standard-2` + a 20 GB persistent disk per test, created and
> torn down each time). A full pass cycles ~5 VMs and takes ~13 minutes. Run it deliberately.

## Findings — what the live run surfaced

Each of these was invisible to `tsc` and the unit gate; the cloud forced them out one at a time.

### 1. Operations were awaited with the wrong primitive (`op.promise()`)

The lifecycle methods awaited each long-running operation with `await op.promise()`.
`@google-cloud/compute` **types** the returned operation as a gax `LROperation` (which *has*
`.promise()`), but its REST transport returns a **bare zonal `IOperation` data object at runtime** —
`.promise()` is not a function on it. So the code compiled and threw `op.promise is not a function` on
the very first call.

**Fix:** drive each operation to completion by long-polling `ZoneOperations.wait` until its status is
`DONE` (`awaitZoneOp` in `gce-compute.ts`). All of this adapter's mutations are zonal operations.

### 2. A completed operation's error was swallowed silently

A GCE operation can reach `DONE` *with* an `error` populated (e.g. the instance was never created). The
wait loop only checked for `DONE`, so `provision` "succeeded" while creating nothing; the next call then
failed on a missing resource, with the real cause lost. `awaitZoneOp` now inspects `operation.error`
after `DONE` and throws with the GCE error code + message. This is what made finding #4 legible.

### 3. Integration timeouts were too short for real provisioning

A full real lifecycle per test — provision (~1 min) + power on/off + an `afterEach` that deletes the
instance **and** its data disk — comfortably exceeds Vitest's unit-oriented 5 s / 10 s defaults, causing
test/hook timeouts and an "already exists" cascade (a half-deleted VM blocking the next test). The
`integration` project now sets `testTimeout` / `hookTimeout` to 5 minutes (`vitest.config.ts`). Fast
adapters (Docker) finish early and never approach this ceiling.

The integration test's own `afterEach` cleanup carried the same broken `op.promise()`; it was rewritten
to wait properly and to delete the instance **before** its still-attached data disk.

### 4. Zone capacity is real and external (`ZONE_RESOURCE_POOL_EXHAUSTED`)

With findings #1–#3 fixed, both `us-east1-b` and `us-east1-c` returned
`ZONE_RESOURCE_POOL_EXHAUSTED` — the zone had no `e2-standard-2` capacity at run time. This is a GCP
capacity condition, **not** a code defect: GCE *accepted* a well-formed request and ran out of
hardware (a malformed request fails differently). The zone is overridable via `BONFIRE_GCE_ZONE`; the
green run used `us-central1-a`.

## Result

**6/6 green** against real GCE in `us-central1-a` (~13 min wall-clock):

```
✓ provision yields a usable handle and a non-Absent state   (150s)
✓ powerOn brings the resource to Running                     (148s)
✓ powerOff leaves the resource not Running                   (183s)
✓ surfaces an address on Running … (ADR 0008)                (156s)
✓ destroy removes the resource (getState -> Absent)          (150s)
✓ round-trips durable state … (skipped: supportsPersistence) (1s)
```

A provisioned VM was observed live with a real external IP (`STATUS=STOPPING`, `EXTERNAL_IP` assigned),
confirming the `Running.address` path end to end. No instances or disks were left behind after the run.

## Scope — what this does and does NOT prove

**Proven:** the GCE control-plane operations work, idempotency holds (404 → no-op), and `getState`
surfaces `natIP:port` from the instance's external IP + the primary port carried in a label.

**Not proven:**
- **That the container actually booted inside the VM.** The contract reads GCE instance *status* and
  builds the address from a label; it does not SSH in or probe the port. The startup script (data-disk
  format/mount, `docker run`) could fail and the lifecycle assertions would still pass because the VM
  *exists*. Confirming the workload runs is a separate manual smoke test (inspect the serial console /
  SSH while up).
- **The env-quoting hardening.** The contract spec uses an empty `env`, so the base64 `--env-file`
  path is exercised only in its empty form. The quoting correctness itself is proven by unit tests on
  `startup-script.ts`, not here.

## Follow-ups

- `awaitZoneOp` has no upper bound: if an operation never reaches `DONE` it would poll indefinitely.
  Add a deadline/attempt cap before this path runs unattended (e.g. the in-VM control plane).
- Add a smoke test that confirms the container is actually serving inside a provisioned VM (closing the
  first "not proven" gap above), and exercise a non-empty `env` against real Container-Optimized OS.

## Reproduce

```bash
gcloud services enable compute.googleapis.com
gcloud auth application-default login            # if ADC not already configured

BONFIRE_GCE_PROJECT=<project> BONFIRE_GCE_ZONE=us-central1-a \
  pnpm vitest run --project integration gce-compute
```
