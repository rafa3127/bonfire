# bonfire-watchdog

The external sweep plane (ADR 0013 D3/D4): a Cloud Run service that Cloud Scheduler pings at low
frequency. Each pass enumerates the Bonfire servers in the configured zone and applies the sweep
policy from `@bonfire/watchdog`:

- **Idle → hibernate.** A VM `TERMINATED` (already auto-rested by the in-VM agent) for longer than
  `HIBERNATE_GRACE_MS` is cold-stored via the core `coldStore` use-case: export the data disk to the
  archive bucket, then destroy VM + disk → idle cost ≈ zero (auto-hibernate-on-idle, ADR 0010 D2).
- **Leak → force-stop.** A VM `RUNNING` whose heartbeat is staler than `STALE_HEARTBEAT_MS` has a dead
  in-VM watcher: it is force-stopped (`powerOff`). A server that never published (still booting) is
  left alone.

It composes the same adapters the CLI uses (`GceCompute`, `GcsArchive`, `GcsHeartbeat`,
`GceInstanceLister`); nothing here re-implements lifecycle logic.

## Surface

| Route | Behaviour |
|-------|-----------|
| `POST /sweep` | Runs one sweep pass; responds `{ sweptAt, results }` (one entry per server). |
| `GET /health` | Liveness probe; no sweep. |

**Authentication is not handled in the app.** The Cloud Run service must require authenticated
invocations, with `roles/run.invoker` granted only to the Scheduler's service account (OIDC). A request
that reaches the handler is already trusted.

## Configuration (env)

| Var | Default | Meaning |
|-----|---------|---------|
| `GCP_PROJECT` | — (required) | Target project. |
| `GCP_ZONE` | `us-central1-a` | Zone the platform provisions game VMs into (the sweep is zone-scoped). |
| `GCS_BUCKET` | — (required) | World-archive bucket (hibernate target). |
| `HEARTBEAT_BUCKET` | — (required) | Bucket the in-VM agents publish heartbeats to. |
| `HEARTBEAT_PREFIX` | `heartbeats/` | Object-name prefix for heartbeats. |
| `NETWORK_TAG` | `bonfire-game` | Tag that marks a VM as a Bonfire server. |
| `HIBERNATE_GRACE_MS` | `1800000` (30 min) | Parked-past-this → cold-store. |
| `STALE_HEARTBEAT_MS` | `600000` (10 min) | Running + silent-past-this → force-stop. |
| `PORT` | `8080` | Injected by Cloud Run. |
| `LOG_LEVEL` | `info` | pino level. |

## Image

Build from the repo root (workspace deps):

```bash
docker build -f apps/bonfire-watchdog/Dockerfile -t <registry>/bonfire/watchdog:<tag> .
```

The runtime image carries the **Google Cloud CLI + ssh client**: the hibernate path streams the data
disk through an ephemeral reader VM over `gcloud compute ssh` (ADR 0009). That also means the runtime
SA needs, beyond compute + archive-bucket access, permission to push the generated SSH key
(instance metadata) — wired with the Terraform watchdog resources.

## Deferred to the batched cloud run

- `gcloud compute ssh` from inside Cloud Run (metadata-based auth + key propagation) is the empirical
  risk of this service — validate the full hibernate path live before trusting the Scheduler with it.
- The Scheduler + Cloud Run + IAM resources live in Terraform (`infra/modules/watchdog`, composed per
  deployment under `infra/deployments/` — ADR 0015).
