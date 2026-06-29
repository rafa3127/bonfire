---
status: accepted
date: 2026-06-29
refines: 0008-cloud-runtime-topology-and-control-plane, 0009-gce-state-export-via-ephemeral-reader
---

# ADR 0010 — Control-plane realization: in-VM auto-rest, external hibernate

## Context

ADR 0008 D5 split the control plane into two planes — **power-on** (`kindle`/`wake`) as an external
request-driven service, and **idle-watch** (`rest`/`hibernate`) as a self-timed service **inside the
VM** — and said "the automatic path may hibernate, not only rest."

Implementing the in-VM idle-watch surfaces a hard contradiction with ADR 0009: `exportState` requires
the VM **stopped** plus an **ephemeral reader worker** that mounts the (detached) data disk. A running
VM therefore **cannot hibernate itself** — it cannot tar its own mounted disk, and it cannot be the
stopped instance the export needs. ADR 0008's "the automatic can hibernate" is not realizable as
written for the in-VM watcher.

This ADR reconciles the split by assigning each lifecycle action to the location that can perform it
**safely**, and scopes what Milestone 3 actually ships.

## Decision

### D1 — The in-VM watcher AUTO-RESTS (self-stop); it never hibernates itself
The idle-watch service runs inside the VM, reuses the domain (the same `reduce`/`WatchEngine` logic as
`palworld-local`) against the **local** server (`localhost`), and on sustained inactivity performs a
clean **rest**: save → graceful shutdown → **stop its own VM**. The data disk persists, so idle cost
falls to **disk-only** (cents) and re-`kindle` is a fast power-on. Self-stop is the one lifecycle action
a live VM can safely take on itself.

### D2 — Hibernate is always EXTERNAL, on an already-stopped server (refines 0008 D5)
Because export needs a stopped VM + a reader worker (ADR 0009), **hibernate is never self-inflicted** —
only an external actor performs it, against a server that is already stopped (rested). This consciously
**narrows ADR 0008 D5**: the *in-VM automatic* path rests; *hibernate* is an external/operator action
(today the `palworld-gce` CLI). Automatic escalation **rest → hibernate after prolonged idle** belongs
to the low-frequency Cloud Scheduler watchdog of **Milestone 5** (which also backstops a leaked VM) —
it is the natural owner of "a server has been stopped long enough; archive and destroy it."

### D3 — The external power-on plane is the CLI for now; a serverless wrapper is deferred
`kindle`/`wake` are request-driven and already implemented as the `palworld-gce` CLI (an operator or
script runs them). Packaging them as a **scale-to-zero Cloud Run/Function** service — the "external
request-driven plane" of ADR 0008 — is a **deployment wrapper over the identical composition** (same
use-cases) and is deferred until there is an inbound channel to host (Discord, Milestone 4). Milestone 3
does **not** require building a Cloud Function; it requires the in-VM watcher, its IAM, and the firewall.

### D4 — IAM, least-privilege
The VM's service account gets exactly what D1 needs: `compute.instances.stop` **on itself** (self-rest).
It does **not** need delete or GCS-write, because it never hibernates itself (D2) — that keeps the
in-VM blast radius minimal. The external hibernate actor (CLI/operator credentials, later the Scheduler
SA) holds the destroy + GCS-write rights.

## Alternatives considered

- **In-VM watcher signals an external endpoint to hibernate it on idle.** Achieves full idle-zero within
  Milestone 3, but requires standing up the external hibernate service now and an authenticated
  VM→service call — more surface, and it duplicates what the Milestone 5 scheduler will own. Rejected for
  Milestone 3 scope; auto-rest already delivers the auto-shutdown promise at disk-only cost.
- **Self-hibernate via the VM orchestrating its own reader worker.** Contradicts ADR 0009 (export needs
  the VM stopped) and is circular (the VM would delete itself mid-operation). Rejected.

## Consequences

- **Milestone 3 DoD becomes:** `kindle` (CLI) → play → **auto-rest** (in-VM, self-stop) when idle →
  re-`kindle`/`wake` (CLI), plus manual/operator `hibernate`→bucket and `wake`. Idle cost after auto-rest
  is **disk-only**; after a (manual) hibernate it is **~zero**.
- **Full auto-hibernate-on-idle (idle ~zero without operator action) moves to Milestone 5** (Cloud
  Scheduler), where the leaked-VM backstop already lives. This is a deliberate scope cut, recorded here.
- The in-VM watcher is largely the existing `WatchEngine`/`run-watch` pointed at `localhost`, plus a
  self-stop compute action — not a from-scratch service.
- The `core` and the port contracts are unchanged; this is composition + deployment + IAM.
