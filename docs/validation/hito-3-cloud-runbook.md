# Runbook — Milestone 3 batched cloud verification

**Design:** ADR 0008 / 0009 / 0010 / 0011 · **Scope:** the cloud steps deferred from the build (real I/O
is slow + billable, so it is batched to the end). Everything here runs against a real GCP project.

The code is complete and unit-gated; this runbook is the **manual/integration** layer that exercises it
end to end. Run the steps in order. Placeholders: `PROJECT`, `ZONE` (e.g. `us-central1-a`), `REGISTRY`
(e.g. `us-docker.pkg.dev/PROJECT/bonfire`), `INSTANCE` (default `palworld`), `SA` (the VM service
account email).

## 0. Prerequisites
- `gcloud` authenticated (`gcloud auth login`; ADC via `gcloud auth application-default login`).
- Docker running locally (to build the agent image).
- `GCS_BUCKET` exists (hibernate/wake target), already validated separately.

## 1. Build + push the in-VM agent image (ADR 0011 D1)
From the repo root (the Dockerfile needs the whole monorepo as context):

```bash
docker build -f apps/palworld-gce-agent/Dockerfile -t REGISTRY/agent:1 .
docker push REGISTRY/agent:1
```

If `pnpm deploy` needs tuning for the workspace, iterate the Dockerfile here — this is the expected
place to shake it out (the agent itself is already unit-tested; only packaging is unproven).

## 2. Service account + least-privilege IAM (ADR 0010 D4 / 0011 D2)
The VM runs as `SA`; grant it exactly stop + get **on its own instance** (resource-scoped), nothing else:

```bash
gcloud iam service-accounts create bonfire-vm --project PROJECT   # if not already present
# After the instance exists (step 4), bind at the instance resource level:
gcloud compute instances add-iam-policy-binding INSTANCE --zone ZONE --project PROJECT \
  --member "serviceAccount:SA" --role roles/compute.instanceAdmin.v1   # or a custom role with only
                                                                       # compute.instances.{stop,get}
```

Prefer a **custom role** holding only `compute.instances.stop` and `compute.instances.get` over
`instanceAdmin.v1` if you want the tightest blast radius. No `start`, `delete`, or GCS-write (the VM
never powers itself on, deletes itself, or hibernates itself).

## 3. Firewall (ADR 0011 D3 — also closes the plaintext-REST follow-up)
Open only the game port; leave REST/RCON closed (default-deny) — the agent reaches REST over loopback:

```bash
gcloud compute firewall-rules create bonfire-game-udp --project PROJECT \
  --direction INGRESS --action ALLOW --rules udp:8211 \
  --target-tags bonfire-game --source-ranges 0.0.0.0/0
# Do NOT create any rule for tcp:8212 (REST) or tcp:25575 (RCON).
```

## 4. Kindle with the agent attached
Set env for `palworld-gce` and kindle. `AGENT_IMAGE` is what turns on the in-VM watcher:

```bash
export GCP_PROJECT=PROJECT GCP_ZONE=ZONE GCS_BUCKET=... ADMIN_PASSWORD=...
export AGENT_IMAGE=REGISTRY/agent:1
export VM_SERVICE_ACCOUNT=SA   # the VM runs as this SA; the agent's ADC inherits its stop+get (step 2)
pnpm --filter palworld-gce build && node apps/palworld-gce/dist/main.js kindle palworld
```

Expected: a VM boots; its startup script mounts the data disk, `docker run`s the game, then
`docker run`s `INSTANCE-agent`. First boot pulls the game via SteamCMD (minutes).

## 5. Verify the loop
1. **Play:** connect a Palworld client to `IP:8211`; confirm the agent logs `watching '<instance>'` and
   the session is `Lit`.
2. **Auto-rest:** disconnect everyone. After `EMBER_GRACE_MS`, the agent should save, gracefully shut the
   server down, and **stop the VM** (`gcloud compute instances describe INSTANCE` → `TERMINATED`). The
   data disk persists (idle cost = disk-only).
3. **Re-kindle:** `... kindle palworld` again → fast power-on (no SteamCMD re-pull); world intact.
4. **Hibernate/wake (external):** `... hibernate palworld` (archives world to GCS, destroys VM+disk),
   then `... wake palworld` (fresh VM, world restored). Idle cost after hibernate ≈ zero.

## What this proves / does not prove
- **Proves:** the two-plane control plane end to end — external kindle/hibernate/wake (CLI) + in-VM
  auto-rest (self-stop) — and that REST/RCON are not publicly reachable.
- **Does not prove:** auto-hibernate-on-idle (idle ≈ zero with no operator) — that is the Milestone 5
  Cloud Scheduler watchdog (ADR 0010 D2), a deliberate scope cut.

## Defects found
_(fill in during the run — mirror `compute-gce-live-gce.md`: compiles ≠ works.)_

- **2026-07-07 — pnpm v10 broke `pnpm deploy` for non-injected workspaces**
  (`ERR_PNPM_DEPLOY_NONINJECTED_WORKSPACE`), exactly in the packaging layer step 1 flagged as the
  unproven one. Fixed with `--legacy` (the pre-v10 self-contained copy) in all three image
  Dockerfiles; images verified by local container smoke before pushing.

- **2026-07-07 — the agent sidecar never started on the real VM: anonymous Artifact Registry pull.**
  COS's docker sends no credentials by itself; the startup script now runs `docker-credential-gcr
  configure-docker` for the agent image's registry before the pull, and the VM SA gains repo-scoped
  `artifactregistry.reader` (+ `logging.logWriter` — the denied log flush forced serial-console
  debugging). Found via `gcloud compute instances get-serial-port-output`. Note the compounding gap
  it exposed: with no agent there is no heartbeat, and never-published is deliberately NOT a leak
  signal — such a VM never self-stops and the watchdog never touches it (the deferred uptime-cap
  backstop is the answer; until then, the operator is the only off switch for an agent-less VM).

- **2026-07-07 — COS's root filesystem is read-only: `docker-credential-gcr` could not write its
  config** (`mkdir /root/.docker: read-only file system`) and, under `set -e`, took the whole startup
  script down with it — game up (starts earlier), agent still never launched. Fixed by pointing
  `DOCKER_CONFIG` at the stateful partition (`/var/lib/bonfire-docker`) before configuring
  credentials; docker and the credential helper both honour it.
