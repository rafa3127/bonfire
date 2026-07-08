---
status: accepted
date: 2026-06-29
refines: 0008-cloud-runtime-topology-and-control-plane, 0010-control-plane-realization
---

# ADR 0011 — In-VM agent deployment, IAM, and firewall

## Context

ADR 0010 defined the in-VM idle-watch agent (auto-rest, self-stop) and noted the remaining work is
"composition + deployment + IAM". The composition root (`palworld-gce-agent`) now exists. This ADR
records the three remaining decisions needed to actually run it on a real VM and to close the
plaintext-REST security follow-up: **how the agent is deployed inside the VM, what IAM it gets, and how
the firewall is shaped**.

The VM is Container-Optimized OS (ADR 0008 D1): the only supported way to run code on it is a container
via `docker`. The game already runs that way, launched by the instance's `startup-script` metadata
(built purely by `buildStartupScript`).

## Decision

### D1 — The agent runs as a sidecar container, launched by the same startup script
`buildStartupScript` gains an optional agent image: when set, after starting the game container it also
`docker run`s the agent with:
- `--network host` — so the agent reaches the game's REST API on `127.0.0.1` **and** the GCE metadata
  server (`metadata.google.internal`) for both self-identification and Application Default Credentials.
- `--restart=on-failure` — a crash retries, but a clean exit does not loop. (After a successful rest the
  agent calls `instances.stop` and the VM powers off regardless, so restart policy is moot at that point.)
- its config via a **base64 `--env-file`** (same injection-proof delivery as the game env): `REST_PORT`,
  `ADMIN_PASSWORD` (to call the local REST API), `POLL_INTERVAL_MS`, and the session-tuning vars.

No service-account key is shipped: on GCE, ADC resolves to the VM's attached service account through the
metadata server automatically, so `GceCompute` (inside the agent) authenticates as the VM with nothing
to distribute. The agent image reference flows `GceComputeOptions.agentImage → buildStartupScript`, set
at the cloud composition root (`palworld-gce`) from an `AGENT_IMAGE` env var; when unset, no agent is
launched (the game still runs, e.g. for a local-style smoke test).

### D2 — IAM: the VM service account gets stop+get on itself, nothing more (realizes 0010 D4)
The instance runs as a dedicated service account granted, at the **instance resource** level, only:
- `compute.instances.stop` — the self-rest action.
- `compute.instances.get` — so `SelfCompute.getState` can observe the instance.

No `start` (power-on is the external plane), no `delete`, no GCS write (it never hibernates itself —
0010 D2). Granted via resource-scoped IAM on the instance, so the SA cannot touch any other VM.

### D3 — Firewall: open only the game port; REST/RCON stay private (closes the security follow-up)
GCP ingress is default-deny, so the rule set is additive and minimal:
- **Allow** UDP `8211` (the game port) from `0.0.0.0/0` to the `bonfire-game` network tag — players need it.
- **Do not** create any rule for REST `8212` or RCON `25575`. They stay closed to the internet by
  default-deny; the agent reaches REST over loopback (host networking), which no firewall rule gates.

This is what the `game-wiring` security note required: the plaintext Basic-auth REST credential never
crosses the public network because REST is never publicly reachable. An operator who needs REST/RCON
from outside uses an IAP/SSH tunnel, not an open port.

## Alternatives considered

- **Run the agent as a systemd unit / raw process on the VM.** COS discourages non-container workloads
  and ships a minimal userland; a container is the idiomatic, reproducible unit. Rejected.
- **Bake the agent into the game image (one container).** Couples two independently-versioned concerns
  and complicates the image build; a sidecar keeps the game image the same one used locally. Rejected.
- **Broad IAM (`roles/compute.instanceAdmin.v1` at the project).** Lets a compromised VM stop/delete any
  instance in the project. Rejected for least-privilege (D2).

## Consequences

- `buildStartupScript` stays pure and unit-tested; the agent-sidecar branch is provable by string
  assertion (no shell needed), like the game branch.
- A new deployment artifact exists: the agent container image (Dockerfile + a build/push step to Artifact
  Registry). Building and pushing it, applying the IAM binding, creating the firewall rule, and the
  end-to-end run are the **batched cloud steps** (a runbook in `docs/validation/`), consistent with the
  project's "real I/O is integration-only / batched" discipline.
- Milestone 3 DoD is now fully realizable: `kindle` (CLI) → play → **auto-rest** (in-VM, self-stop) →
  re-`kindle`/`wake`, with REST/RCON private and idle cost at disk-only after a rest.

## Amendment (2026-07-08) — D3 refined by two live findings

The **posture** of D3 (open only the game's public surface; REST/RCON never publicly reachable) is
unchanged. Two things about its **realization** proved wrong in production:

1. **The public surface is game UDP + query UDP, not the game port alone.** A community/crossplay
   server answers discovery and join negotiation on the query port (default `27015`); with only
   `8211` open the console join flow died silently. The GCP rule now opens both, and the query port
   is declared in `ComputeSpec.ports` by the cloud composition roots (with `QUERY_PORT` also fed to
   the container), so the surface derives from one place.
2. **There are TWO firewalls, and D3 had only considered one.** Container-Optimized OS ships its own
   iptables with `INPUT DROP` (accepting only loopback/ICMP/established/tcp:22), and with
   `--network host` docker adds no per-port rules — so every inbound game packet was dropped inside
   the VM while the GCP rule stood open. The startup script now opens the HOST firewall for exactly
   the spec's UDP ports; TCP (REST/RCON) stays host-closed, preserving this ADR's posture at both
   layers. Diagnostic trap worth recording: tcpdump taps before netfilter, so captures showed joins
   "arriving and going unanswered" — which exonerated the network for weeks. The full defect ladder
   lives in `docs/validation/hito-4-discord-cloud-runbook.md` (2026-07-08 entries).
