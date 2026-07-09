---
status: accepted
date: 2026-07-09
refines: 0012-communication-control-plane-topology, 0014-discord-front-door-on-cloud-run
---

# ADR 0016 — Front-door in-flight operation visibility + ack-before-SDKs

## Context

Two defects surfaced during the 2026-07-09 poisoned-archive incident (hito-5 runbook, same-day
entries), both properties of the **front door**, not of the domain:

1. **The status surface lies during lifecycle sagas.** `wake` and `hibernate` are multi-minute
   orchestrations that deliberately drive the VM through raw states that mean something else when
   read in isolation: a wake powers the VM **off** to give its disk to the import reader, so for
   several minutes the compute honestly reports `TERMINATED`. A `/bonfire status` in that window
   said "💤 Resting — `/bonfire light` to relight", and a `/bonfire light` in that window would
   `powerOn` the VM **mid-import, without its data disk** — the same shell-VM failure the incident
   had just cleaned up. This is a race condition wearing a UX costume. The stateless handler reads
   the instantaneous `ComputeState` and cannot distinguish "resting" from "mid-wake" — although the
   very process answering the command is the one *executing* that wake (the deferred work rides the
   Cloud Run instance, ADR 0014 D3), and although the domain has named this state since day one:
   **KINDLING**.

2. **The first command after idle always dies.** Discord demands the interaction ack within 3 s;
   the scale-to-zero cold start holds the POST while the container boots, and the boot is dominated
   by statically importing the GCP SDKs (~3 s of the ~5 s at 1 vCPU) — which the ack path does not
   need: verifying Ed25519 and answering DEFERRED takes `node:crypto` and an HTTP server, nothing
   else. `startup_cpu_boost` (applied with this incident) narrows the window but cannot win the
   race structurally.

## Decision

### D1 — An in-process operations gate, consulted by the handler, owned by the host

`comms-discord` gains a tiny `OperationsGate` — `current(): {kind, startedAt} | null` plus
`begin/end` — injected through `CommandHandlerPorts` (optional; absent = today's behavior, so the
local dev host is untouched). The handler itself brackets its long orchestrations (`wake` from
`light`/`/bonfire-admin wake`, `hibernate`/`coldStore`) with `begin`/`end` (`finally`-guaranteed),
and consults the gate FIRST in `light`, `status` and `who`:

- `status`/`who` during a wake: "🔥 Kindling — the world is being restored from the archive
  (~N min in); the address arrives with the ready announcement." During a hibernate: the archiving
  equivalent. The raw compute read is skipped — during a saga it is *noise*, not signal.
- `light` during a wake: "already kindling" (and it still counts as a boot in progress for the
  host's readiness watcher). During a hibernate: declined plainly — relighting mid-archive is the
  disk-detach race again from the other side.

The gate is **in-process state**, deliberately: the deferred work rides the single Cloud Run
instance (max 1, `cpu_idle=false` — ADR 0014 D3), so the process running the saga is the process
answering commands. If the instance dies mid-saga the latch is lost and status falls back to raw
compute — exactly today's behavior, accepted as the degraded mode. A durable marker (GCS object
with TTL semantics) buys crash-survival at the cost of stale-marker cleanup logic; deferred until
an instance death mid-saga is actually observed.

### D2 — Transitional compute states are worded as transitions

`toComputeState` folds `STOPPING`/`SUSPENDING` into `Running` (health `unhealthy`, no address —
ADR 0008 D4), and a just-started VM can be `RUNNING` before its NAT IP lands. The handler stops
rendering that as ``up at `unknown address` ``: a Running state without an address reads "the VM
is in transition — no address right now". The `unknown address` fallback disappears from operator
messages.

### D3 — The ack path loads before the SDKs (lazy composition)

`palworld-discord-gce`'s `main.ts` splits its imports: the HTTP server, config, Ed25519
verification and the interaction protocol load statically (all light); the adapter composition
(`GceCompute`, `GcsArchive`, `GcsHeartbeat`, `PalworldServer`) moves behind a memoized dynamic
`import()` resolved on the **first command** — after the DEFERRED ack, inside Discord's 15-minute
follow-up window. Cold-start listen drops to well under the 3 s deadline; the first command after
idle stops dying. `startup_cpu_boost` stays (it also accelerates the SDK load when it does happen).

## Alternatives considered

- **A durable in-flight marker (GCS) instead of the in-process gate.** Survives instance death,
  but every saga then needs marker cleanup on every failure path, plus staleness heuristics for a
  crashed writer. Rejected for now per D1: the single-instance topology makes in-process state
  correct in the non-crash case, and the crash case degrades to today's behavior.
- **Modeling the saga in `core` (a persisted domain state machine for the front door).** The domain
  vocabulary (KINDLING/EMBERS) already exists for the watch loop; persisting a domain state for the
  request/response plane adds a state store the hexagon does not otherwise need. Rejected: the gate
  is composition-level truth (what is *this process* doing), not domain truth.
- **`min_instances = 1` for the cold start.** With `cpu_idle=false` this bills a full instance 24/7
  (~$45+/mo per deployment) to solve a problem lazy composition solves for free. Rejected.

## Consequences

- `comms-discord`: `OperationsGate` type + an `InMemoryOperationsGate`, handler consultation in
  `light`/`status`/`who`, begin/end bracketing in the four long orchestrations, D2 wording — all
  under the 100% unit gate.
- `palworld-discord-gce`: lazy composition (D3) + owns one `InMemoryOperationsGate` instance across
  commands. The local dev host may adopt the gate later; without it, nothing changes.
- The KINDLING/archiving windows become honest in Discord, and the mid-saga `light` race is closed
  at the handler, not by operator discipline.
- A crashed instance mid-saga still reads raw states (accepted degraded mode, D1).
