# Runbook — Milestone 5 batched cloud verification (Terraform + watchdog)

**Design:** ADR 0013 · **Scope:** the cloud steps deferred from the build. Everything here runs against
a real GCP project and is billable; batch it with (and after) the Milestone 3 runbook, since the sweep
scenarios need a real game VM to act on.

Since the Terraform footprint exists, provisioning is `terraform apply`, not hand-run `gcloud` — the
Milestone 3 runbook's steps 2 (SA/IAM) and 3 (firewall) are superseded by it (the per-instance role
*binding* is applied by `GceCompute.provision`). Placeholders: `PROJECT`, `REGION` (e.g. `us-east1`),
`ZONE` (e.g. `us-central1-a`), `REPO` (the `image_repository` output).

> **Layout note (2026-07-08, ADR 0015):** this run was executed against the original single root
> `infra/gcp/`, since migrated to `infra/deployments/big-school` (modules + per-deployment state, same
> backend). The commands below keep their historical paths; for a fresh run substitute
> `infra/deployments/big-school` and the module addresses (e.g.
> `-target=module.platform.google_artifact_registry_repository.images`).

## 0. Prerequisites

- `gcloud` + ADC authenticated; Docker running locally; Terraform ≥ 1.6.
- The state backend bucket exists (see `infra/README.md` bootstrap).
- The deployment's `terraform.tfvars` filled in (project, buckets, `watchdog_image`).

## 1. Adopt + apply the platform (increments 1+2)

```bash
cd infra/gcp   # today: infra/deployments/big-school (see layout note)
terraform init
terraform import google_storage_bucket.saves SAVE_BUCKET_NAME   # never recreate the worlds
terraform apply -target=google_artifact_registry_repository.images   # repo first: the image push needs it
```

## 2. Build + push the watchdog image

From the repo root (workspace context):

```bash
docker build -f apps/bonfire-watchdog/Dockerfile -t REPO/watchdog:1 .
docker push REPO/watchdog:1
```

Point `watchdog_image` at the pushed tag, then apply the rest:

```bash
terraform apply
terraform plan   # confirm clean (no drift)
```

## 3. Smoke the service

`/health` is IAM-gated like everything else, so call it authenticated:

```bash
URL=$(terraform output -raw watchdog_url)
curl -H "Authorization: Bearer $(gcloud auth print-identity-token)" $URL/health   # expect {"ok":true}
```

A manual sweep against an empty zone must answer an empty result set:

```bash
curl -X POST -H "Authorization: Bearer $(gcloud auth print-identity-token)" $URL/sweep
# expect {"sweptAt":"...","results":[]}
```

(Your user identity needs `run.invoker` for these manual curls, or temporarily grant it.)

## 4. Scenario A — idle → hibernate (auto-hibernate-on-idle, ADR 0010 D2)

1. Kindle a server (Milestone 3 runbook) and let the in-VM agent auto-`rest` it (or stop it manually)
   → VM `TERMINATED`, disk present.
2. For a fast pass, lower the grace: `terraform apply -var hibernate_grace_ms=60000`.
3. Trigger a sweep: `gcloud scheduler jobs run bonfire-watchdog-sweep --location REGION` (or the curl).
4. **Expect:** the response reports `hibernate` + `acted:true`; the archive object exists in the save
   bucket (named after the instance); VM **and** data disk are gone; a re-`wake` from `palworld-gce`
   restores the world.

This is the empirical risk #1 of the milestone: `exportState` shells out to `gcloud compute ssh` **from
inside Cloud Run** (metadata-based gcloud auth, SSH keypair generation, key push via instance metadata,
egress to the reader's public IP). If it bites, the fallback direction is a keyed SSH client instead of
the gcloud CLI (anticipated in ADR 0009).

## 5. Scenario B — leak → force-stop (the backstop, ADR 0013 D4)

1. Kindle a server **without** the agent sidecar (unset `AGENT_IMAGE`) — a running VM that never
   publishes a heartbeat must be left alone: trigger a sweep, expect `none` (never kill a booting
   server). Then rest it manually.
2. Kindle **with** the agent, wait for heartbeats in the heartbeat bucket, then kill the agent container
   inside the VM (`docker rm -f bonfire-agent` over SSH) so the heartbeat goes stale.
3. After `stale_heartbeat_ms` (lower it via `-var` for a fast pass), trigger a sweep.
4. **Expect:** `force-stop` + `acted:true`; the VM is `TERMINATED`; the world is intact on the disk
   (force-stop is not graceful by design — the dead watcher means no clean save was possible, mirroring
   ADR 0005). A later sweep then cold-stores it via Scenario A.

## 6. Let the Scheduler drive

Leave the job on its normal cadence and confirm at least one unattended tick executes (Scheduler logs +
Cloud Run request logs), proving the OIDC path end to end.

## What this proves / does not prove

- **Proves:** reproducible provisioning (import + clean plan), the OIDC trigger chain, both sweep
  actions against real instances, the export path from a serverless host, and idle cost reaching ≈zero
  with no operator action.
- **Does not prove:** multi-zone sweeps (the lister is zone-scoped by design); behaviour when a sweep
  outlives the Scheduler's 30-min attempt deadline (watch for it on a large world — the service keeps
  its 60-min ceiling and actions are idempotent, but observe it once); tar byte-determinism on COS
  (asserted by the Milestone 3 round-trip, shared risk).

## Defects found

_Record here what the run surfaces, as the Milestone 3 runbook does._

- **2026-07-07 — `/healthz` is a GFE-reserved path.** Google's frontend intercepts `/healthz` on
  `run.app` hosts and answers its own HTML 404 before the request reaches the container (any method;
  `/health` and every other path route normally). Both services renamed their probe to `/health`.

- **2026-07-08 — a warm boot revives the game with the PREVIOUS boot's PUBLIC_IP.** Re-kindling a
  rested VM (`instances.start`) re-runs the startup script over a boot disk that still holds the old
  containers: docker's restart policy revives the game with the env baked at container creation — the
  previous ephemeral IP — and the `docker run` name conflict then kills the whole script under
  `set -e` (exit 125, observed on serial console), so the EOS patch and the agent run never execute
  on warm boots. Net effect: the EOS lobby hands out a dead address (console joins time out) while
  the Discord announce — which reads the live VM — shows the correct one. Fixed in the script:
  `docker rm -f` both containers before their `docker run` (env is fixed at creation; only a
  re-create carries the fresh IP). A VM provisioned before the fix keeps the broken script in its
  metadata until its next hibernate → wake.

- **2026-07-08 — risk #1 bit exactly as predicted, and it was quoting:** the first live auto-hibernate
  fired on time (trigger/grace/classification perfect) and died at `gcloud compute ssh` — Node's
  `shell:true` with an args ARRAY concatenates unescaped, so the reader command's `;`/`do` spilled
  into Cloud Run's /bin/sh ("Syntax error: 'do' unexpected") before gcloud ran. Fixed: POSIX spawns
  gcloud directly (no shell, args verbatim); Windows gets one pre-quoted line. Secondary defect from
  the same window: a half-failed export leaves the disk detached and every RETRY then died at detach
  (INVALID_USAGE) — detach is now tolerant of already-detached, so the sweep self-heals.
