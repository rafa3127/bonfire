---
status: accepted
date: 2026-06-23
refines: 0006-decoupled-persistence-archive-port, 0007-cloud-topology-and-lifecycle-control-surface
---

# ADR 0008 — Cloud runtime topology and the two-plane control plane

## Context

ADR 0007 settled the cloud *control surface* (one project = the platform; the cloud compute
adapter implements the full `ComputePort`; the communicator exposes the safe four) but left four
questions explicitly open, to be resolved before writing the `GceCompute` / `GcsArchive` adapters:

- **(a)** Where the watch loop / control plane runs (the clock is continuous; Cloud Run is request-driven).
- **(b)** Region / zone selection.
- **(c)** Whether to bake a custom VM image to keep `wake` latency low.
- **(d)** `exportState` against a non-running VM (reading the disk without a live instance).

This ADR resolves them and pins the concrete runtime topology for Milestone 3. It also records the
**one contract change** the design forces (a server address on `ComputeState`) and **consciously
revisits ADR 0007 D4** (the automatic path may hibernate, not only rest).

A guiding constraint throughout: **everything below the port contracts is adapter/deployment detail
and stays swappable.** The `core` (the `ComputePort`/`ArchivePort` contracts and the
`hibernate`/`wake` use-cases) does not change except for the single, isolated address field in D3.

## Decision

### D1 — Compute unit: a Container-Optimized OS VM running the same container (resolves 0007-c)
`GceCompute.provision` creates a GCE VM on **Container-Optimized OS** that pulls and runs the **same
container image** already used locally (via the `gce-container-declaration` metadata). `ComputeSpec.image`
keeps meaning exactly what it means for Docker — a container image reference — so the hexagonal promise
(same artifact, swappable backend) holds literally.

**Custom/baked VM image is rejected** (0007-c answered "no"). It would shave only the image pull
(~30–45 s) off a cold `wake`, while the dominant cost is the ~7–8 GB of game binaries, which a baked
*container* image does not address. The binary cost is handled by the persistence model (D2), not by
image baking. Baking would also add a build pipeline to maintain and diverge `ComputeSpec.image` from
its Docker meaning. If image-pull latency ever matters, the saving is known to be marginal.

### D2 — Persistence mechanics: separate data disk, whole-volume archive, self-healing boot (resolves 0007-d)
- **Disk layout.** A **separate data disk** holds the game install — **both the binaries and the
  world** (exactly what the Docker named volume holds today); the **boot disk is COS only** (small,
  ephemeral, recreated on each provision). This keeps `GceCompute` game-agnostic: it
  exports/imports/destroys "the data disk"; *what* is on it is `ComputeSpec.volumes` / image setup, not
  adapter knowledge. The separate disk is also what makes it detachable for the ephemeral-reader case
  below. (Sizing is deployment config: the data disk must fit the binaries + world.) A future
  world-only archive would move the binaries out of the archived set; the self-healing boot below makes
  that a one-line toggle — see archive granularity.
- **First-cut archive granularity: the whole data volume** (binaries + world) to **GCS, Standard or
  Nearline** class. Because `hibernate`/`wake` is the *common* cycle (not rare), `wake` latency is what
  the player waits on. Restoring ~8 GB from same-region GCS (~5 min, predictable) beats re-running
  SteamCMD over the public internet (~5–15 min, variable). Storage of ~8 GB is cents/month, so the cost
  argument against it is negligible. *Not* Coldline/Archive — those charge for retrieval and have
  minimum-storage durations, wrong for frequently-restored data.
- **Self-healing boot.** The VM startup reconciles binaries: present on the restored disk → use them;
  absent → fetch via SteamCMD. The same wake path therefore works whether the archive carried binaries
  or not, so switching to a **world-only** archive (a deferred optimization, e.g. once many servers make
  storage add up) is a **one-line toggle on the export side** — no change to the wake path.
- **`exportState` / `importState` need an ephemeral reader** (a GCE persistent disk has no "read the
  bytes" API without an attached instance; native snapshots were rejected in ADR 0006 D1 for migration
  portability). Two homes, by trigger:
  - **Common path — the VM archives itself while alive.** When the on-VM watch loop (D5) decides to
    hibernate, the still-running VM reads its own data disk and pushes the blob to GCS *before* deleting
    itself. This **dissolves open question (d)** for the common case: there is a live reader.
  - **Stopped-server path — an ephemeral worker.** Hibernating an *already-stopped* server (an operator
    action) still needs a reader: detach the data disk, attach it to a throwaway `e2-micro`, archive,
    delete the worker. This is the only place the worker is needed.
  - Both are hidden inside `GceCompute`; the contract and `hibernate`/`wake` are unchanged. This is the
    highest-risk piece of Milestone 3 and is to be **validated empirically** by the existing
    `computeContract` round-trip run against real GCE.

### D3 — Networking: dynamic IP, with the address surfaced on the contract
- **Dynamic ephemeral IP; no static reserved IP.** A reserved IP bills even while the VM is destroyed
  (against the near-zero-idle goal), and the IP changes on **every** power-on anyway (a stopped GCE
  instance loses its ephemeral IP and gets a new one on start) — so the hot `kindle`/`rest` cycle, not
  only cold `wake`, produces a new address.
- **Contract change (the only one): `ComputeState.Running` gains an optional `address`.** Because the
  address is *observable state of a running resource* (not a one-off return value), it belongs on
  `ComputeState`, surfaced through `getState`:

  ```ts
  | { tag: 'Running'; health: 'starting' | 'healthy' | 'unhealthy'; address?: string }
  ```

  It is optional and only present on `Running` (no address when `Absent`/`Stopped`/`Starting`). The
  `hibernate`/`wake` use-cases stay pure; a one-shot `wake` just calls `getState` afterward to learn the
  address. **Per SDD, this change ships in an isolated commit — `core` type + `FakeCompute` + the
  `computeContract` assertion + `DockerCompute` filling it (`localhost:hostPort`) — before any
  `GceCompute` code.**
- **Firewall.** A standing VPC rule opens **UDP 8211** (game) to the world; admin ports (RCON/REST) are
  restricted to the control-plane source. `provision` applies a network tag so the standing rule targets
  the VM.
- **A stable DNS hostname** (an A record re-pointed to the new IP on each wake) is the deferred
  zero-cost stability optimization. Until then the communicator announces the dynamic address it gets
  from `getState` (D5). It is deferred, not rejected — and it is exactly why the address lives on the
  contract now.

### D4 — `getState` mapping; `health` is informational (resolves 0007-b's runtime aspect)
The GCE instance `status` maps directly onto `ComputeState`:

| GCE `status` | `ComputeState` |
|---|---|
| not found (404) | `Absent` |
| `PROVISIONING`, `STAGING` | `Starting` |
| `RUNNING` | `Running { health, address }` |
| `STOPPING`, `SUSPENDING` | `Running` (transitional — not yet stopped; the Dousing wait keeps polling) |
| `TERMINATED`, `SUSPENDED` | `Stopped` |
| `REPAIRING` | `Failed { reason }` |

- **`health` is informational.** The domain (`reduce`) never consumes `ComputeState` at all; the shell
  reads only the `.tag`. Nothing branches on `health`. So `RUNNING → health: 'healthy'` ("the VM is up")
  is sufficient and honest — **no GCE health checks (load balancer / MIG) are needed**. Game readiness
  is already determined by `GameServerPort.status()`.
- **`address`** is read from `networkInterfaces[].accessConfigs[].natIP` plus the game port from the spec.
- **The existing enum suffices** — no `Stopping` tag is needed (the transitional states map to `Running`
  so the shell keeps waiting until `TERMINATED → Stopped`). The only contract change remains D3's `address`.
- Region/zone (0007-b) is **deployment config**, not decided here.

### D5 — A two-plane control plane: external ignition, on-VM idle watch (resolves 0007-a)
The control plane is not one place; it is **two responsibilities matched to two trigger shapes**, with a
baton pass:

- **Ignition (`kindle`/`wake`) — external, request-driven.** A Cloud Function / Cloud Run handler that
  **scales to zero** and is always reachable. It is fired by a human action (it is *not* polled), so its
  shape matches the event. It provisions/wakes the VM, reads `address` via `getState`, and emits
  `ServerReady` to the communicator — which **resolves the deferred "who announces the address"** from
  ADR 0007. It also hosts the inbound communicator commands.
- **Idle watch (`rest`/`hibernate`) — on the VM, self-timed.** A mini-service inside the VM polls the
  local game server on its own internal clock (e.g. every 20 min) and triggers shutdown. It lives and
  dies with the server: when the VM is off there is nothing to watch and **nothing external polls**.
  This is why the periodic check is *not* a scheduled Cloud Function — co-locating it with the only thing
  that needs watching avoids paying a poller to run forever.

The watch loop is **shell, not a port**: it consumes the ports and runs `reduce`. The `core` is agnostic
to *where* it runs, so placing it on the VM is a composition-root/deployment choice, not a contract one.

**Revisiting ADR 0007 D4 (consciously).** ADR 0007 said the automatic idle path triggers `rest` (stop).
Here the automatic path may instead **`hibernate` (destroy)**, because (1) the project goal is near-zero
idle, which only `destroy` achieves (a stopped VM still bills for its disk), and (2) on-VM self-archival
(D2) removes the export-without-live-VM risk for exactly this path. Hot `rest` (fast start/stop) remains
available as a policy choice; which one the automatic path uses is still policy, now leaning to hibernate.

## Alternatives considered

- **Baked custom VM image (D1)** — rejected: marginal wake saving; the real cost is game binaries (D2).
- **Native game install on the VM (no container)** — rejected: discards container portability, leaks
  game-specific install logic into infrastructure.
- **Managed compute (Cloud Run / GKE) for the game server** — rejected: the server is stateful,
  long-lived and UDP; Cloud Run is request-driven and stateless, GKE is overkill. (Cloud Run *does* host
  the ignition plane, D5 — but not the game server.)
- **World-only archive now (D2)** — deferred, not chosen: it makes `wake` depend on SteamCMD-over-internet
  (slow, variable) for the common cycle. Kept as a one-line future toggle thanks to self-healing boot.
- **Static reserved IP (D3)** — rejected: standing cost while idle, and the IP changes on every power-on
  regardless.
- **`wake` returns the address (D3)** — rejected in favour of `ComputeState.address`: the address changes
  on every power-on (incl. hot `kindle`), so it is observable state, not a wake-only return value.
- **GCE health checks for `health` (D4)** — rejected: nothing consumes `health`; it would be infra for an
  unused field.
- **Idle check as a scheduled (Cloud Scheduler → Function) poll (D5)** — rejected as the *primary*
  mechanism: it would pay a poller to run forever; the on-VM self-timed loop is free and disappears with
  the server. A *low-frequency* scheduled sweep is kept only as the crash backstop below.

## Consequences

- One isolated `core` change ships first (D3 `address`), then `GcsArchive`, then `GceCompute` (full
  `ComputePort`), each validated by the existing contracts (`archiveContract`, `computeContract`) run
  env-gated against real GCP.
- `GceCompute` is COS-container based; the world lives on a separate data disk; archives are whole-volume
  to GCS Standard/Nearline; export uses self-archival (common) or an ephemeral worker (stopped server).
- The control plane is split: a scale-to-zero Cloud Run/Function ignition handler (also the communicator
  ingress and `ServerReady` source) plus an on-VM self-timed idle watcher.
- The automatic idle path leans to `hibernate`; hot `rest` stays available (policy).

### Still open / risks (carried into implementation and Milestone 5)
- **Crash backstop.** If the on-VM watcher dies, the VM leaks (cost). A **low-frequency** Cloud Scheduler
  sweep for orphaned/idle VMs is the safety net — Milestone 5, but a known risk now.
- **Single lifecycle owner.** The VM owns the OFF direction, the external plane owns ON; keep that split
  clean to avoid split-brain.
- **IAM.** The VM's service account needs permission to stop/delete its own instance and write to GCS.
- **Empirical validation.** The ephemeral-reader export path (D2, stopped-server case) and self-archival
  are the highest-risk mechanics; validate with `computeContract` against real GCE before trusting them.
- **Region/zone (0007-b)** remains deployment config, to be set with the rest of the GCP wiring.
