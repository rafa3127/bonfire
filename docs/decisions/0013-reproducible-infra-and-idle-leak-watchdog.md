---
status: accepted
date: 2026-06-30
refines: 0008-cloud-runtime-topology-and-control-plane, 0010-control-plane-realization, 0011-in-vm-agent-deployment-iam-firewall, 0012-communication-control-plane-topology
---

# ADR 0013 — Reproducible infrastructure (Terraform) and the idle/leak watchdog

## Context

The GCP footprint is provisioned by hand today: the runbook in `docs/validation/hito-3-cloud-runbook.md`
enables APIs, creates the save bucket, the VM service account, the least-privilege custom role, the IAM
bindings, and the `udp:8211` firewall rule with a sequence of `gcloud` commands. That is not
reproducible and not self-documenting.

Two control-plane gaps were also deferred to this milestone on purpose (ADR 0010 D2):

- **Auto-hibernate-on-idle.** The in-VM agent does auto-`rest` (stop the VM; idle cost = disk-only), but
  it cannot hibernate or destroy itself — a stopped VM has no process to re-power it, and a live VM
  deleting itself is unsafe. Driving idle cost to ≈zero requires an *external* actor that takes an
  already-rested VM and archives+destroys it.
- **The anti-leak backstop.** If the in-VM watcher dies, a `RUNNING` VM is left billing forever (an
  orphan = a cost leak). Catching that needs an external sweep, independent of the in-VM plane —
  defence in depth.

This ADR records how the static footprint becomes reproducible and how the external sweep is built.

## Decision

### D1 — Terraform, with remote state in GCS

Infrastructure-as-code is **Terraform (HCL)**, rooted at `infra/gcp/`, with **remote state in a GCS
backend bucket**. Terraform is the declarative lingua franca of GCP provisioning and is legible to a
reader who has never seen this repo (the repo aims to stay self-contained, potentially open source); the
watchdog logic stays TypeScript regardless (D3), so a single-language argument does not favour a
programmable IaC tool here. Remote state makes the footprint reproducible across machines and survives
loss of the local checkout.

### D2 — Ownership boundary: Terraform owns the static platform, the adapter owns the dynamic per-server lifecycle

The line is **lifetime**, not resource type:

- **Terraform owns what exists even when no server is lit:** enabled APIs, the save bucket, the VM
  service account + the least-privilege custom role (`compute.instances.{stop,get}`), the resource-scoped
  IAM bindings, the `udp:8211` firewall rule, and all watchdog resources (Cloud Run service, Cloud
  Scheduler job, their service accounts/IAM).
- **`palworld-gce` keeps owning the ephemeral per-server resources:** the VM and its data disk are created
  at `kindle` and destroyed at `hibernate`, driven by the running control plane — not by Terraform.
  Terraform must never try to manage a per-server VM, or its state would thrash against the adapter on
  every kindle/rest cycle.

Because the static resources already exist (created by hand), they are adopted via `terraform import`, not
recreated — the working bucket and SA are never destroyed to satisfy state.

### D3 — Watchdog topology: Cloud Scheduler → Cloud Run, composing core use-cases

A low-frequency **Cloud Scheduler** job invokes a **Cloud Run** service over authenticated HTTP (OIDC).
The service is a new composition root, `apps/bonfire-watchdog`, that wires the **same** `GceCompute` +
`GcsArchive` adapters and the **same `core` orchestration** the CLI uses. The watchdog adds *policy* (the
sweep: list servers, classify, decide) on top of reused *mechanism* — it does not re-implement lifecycle
logic, so the hexagon holds.

One subtlety: the existing `hibernate` use-case assumes a live server (`save → powerOff → exportState`),
but the idle-hibernate trigger (D4) acts on a server that is **already stopped and already saved** (the
agent saved and gracefully shut the game down before stopping the VM). The cold tail it needs is
`exportState → archive.save → destroy`, with no save step. Whether that reuses `hibernate` or a minimal
new core use-case (`coldStore`, for the already-stopped precondition) is settled in the build; if it
touches `core`, that change ships **contract-first in its own commit**, per the project's SDD discipline.

### D4 — The sweep policy: two triggers, two signals

Each sweep classifies every Bonfire server (by network tag / label) and acts:

- **Idle → hibernate.** A VM `TERMINATED` (already auto-rested) for longer than a configurable
  `hibernateGraceMs` is cold-stored: archive the data disk to GCS, then destroy VM + disk → idle cost
  ≈zero. This realizes auto-hibernate-on-idle (ADR 0010 D2). No live signal is needed — it is pure state
  plus duration.
- **Leak → force-rest.** A VM `RUNNING` whose heartbeat is **stale** beyond a configurable
  `staleHeartbeatMs` (the in-VM watcher is presumed dead) is force-stopped (`powerOff`). This is a
  backstop, not graceful rest: a dead watcher means no clean save is possible, so the action mirrors the
  domain's existing "unreachable → forced power-off" rule (ADR 0005). Graceful rest stays the in-VM
  plane's job.

The Scheduler cadence is low (e.g. every 10–15 min): the in-VM agent is the primary, fast control; the
watchdog only catches what leaks past it.

### D5 — Realize the GCS heartbeat now (pulled forward from Milestone 4)

The leak signal in D4 needs to know a `RUNNING` VM has gone quiet, but the game REST stays firewalled
(ADR 0011), so the watchdog cannot poll it. The answer is the heartbeat ADR 0012 D5.1 already specified
as types-only: the in-VM agent **publishes** a heartbeat to GCS, and readers consume it. This milestone
makes it real:

- a **publisher** in `palworld-gce-agent` that writes the heartbeat blob to GCS each poll;
- a **GCS-backed `HeartbeatReader`** consumed by both the watchdog (liveness) and the Discord front door
  (player `/status`, `/who`).

**Freshness comes from the GCS object's server-side update time, not a timestamp inside the payload.**
A client-written timestamp would depend on the VM's clock and reopen the determinism concerns seen with
the export tar; the object's `updated` metadata is server-authoritative and free. The heartbeat stays an
**app-level** concern (an injectable port at the composition roots), not a `core` port — consistent with
ADR 0012 — so `core` is untouched by D5.

Publishing has an **IAM consequence that refines ADR 0011 D2**: the in-VM agent now needs object write,
which the stop+get-only VM service account did not have. To keep that grant away from durable world
saves, heartbeats live in a **separate, throwaway bucket** (a 1-day lifecycle reaps orphans), and the SA
gets `roles/storage.objectUser` (overwrite needs create + delete) **on the heartbeat bucket only**. The
worst a compromised VM can do with it is scribble on transient status blobs; world archives stay
unreachable to it. This is the one bucket-level binding that is static (the SA and bucket exist whether
or not a server is lit), so it lives in Terraform — unlike the per-instance stop+get binding (D2/0011).

## Alternatives considered

- **Pulumi-TS instead of Terraform.** Keeps one language across infra + watchdog. Rejected: the watchdog
  is a deployed TS service either way, so co-location is marginal; Terraform/HCL is the more universally
  legible, declarative standard for a repo that may go open source. (D1)
- **Terraform owns the per-server VMs too.** Rejected: those resources are created/destroyed at runtime by
  the control plane; Terraform managing them would fight the adapter and thrash state every cycle. (D2)
- **A max-uptime cap as the leak signal** (stop any VM running > N hours). Rejected as the primary signal:
  it cannot tell a long legitimate session from an orphan. The heartbeat is precise; we accept the
  resulting coupling to the Milestone 4 heartbeat. (A blunt uptime cap may still be added later as a
  last-ditch safety, but it is not the mechanism.)
- **A client-written timestamp in the heartbeat payload.** Rejected for clock-skew/determinism; use the
  GCS object's server update time. (D5)

## Consequences

- A new `infra/gcp/` Terraform root + a GCS state backend bucket; the resources currently created by the
  runbook are imported into state, so the runbook's manual `gcloud` steps are superseded by
  `terraform apply`. The deferred Milestone 3/4 cloud runs get easier: provisioning becomes `apply`, not a
  hand-run checklist.
- A new composition root `apps/bonfire-watchdog` (Cloud Run), reusing `GceCompute` + `GcsArchive` + core
  orchestration; its only new code is the sweep policy.
- The agent gains a heartbeat publisher; a GCS-backed `HeartbeatReader` adapter appears, used by the
  watchdog and (later) the Discord front door. `core` is untouched unless the cold-store use-case (D3) is
  needed, which would be a separate contract-first commit.
- Milestone 5 is now **coupled to the Milestone 4 heartbeat** (accepted in D5): the publisher/reader land
  here rather than waiting for the Discord cloud run.
- Auto-hibernate-on-idle (ADR 0010 D2) is finally realized: idle cost reaches ≈zero with no operator
  action, the in-VM agent still doing graceful auto-`rest`.
- Validation stays **batched and billable** (a real `apply` + a live sweep against real instances),
  consistent with the project's "real I/O is integration-only / batched" discipline.
