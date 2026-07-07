# `infra/gcp` — Bonfire platform infrastructure (Terraform)

Reproducible provisioning of the **static** GCP platform, per **ADR 0013**. This replaces the by-hand
`gcloud` steps in `docs/validation/hito-3-cloud-runbook.md`: enabling APIs, the world-save bucket, the
least-privilege VM service account + custom role, and the game firewall rule.

## Ownership boundary (ADR 0013 D2)

The line is **lifetime**, not resource type:

- **Terraform owns what exists when no server is lit** — APIs, the save bucket, the VM service account +
  custom role, the firewall rule, the image repository, and the watchdog (Cloud Run + Cloud Scheduler +
  its identities).
- **`palworld-gce` (the adapter) owns the ephemeral per-server resources** — the VM and its data disk,
  created at `kindle` and destroyed at `hibernate`. Terraform must never manage a per-server VM, or its
  state would thrash on every kindle/rest cycle. The per-instance IAM binding (granting the SA stop+get
  on *its own* instance) is likewise per-server, so it lives at provision time, not here (see `iam.tf`).

## State backend (bootstrap)

State lives in a GCS bucket (`versions.tf`). That bucket is the one chicken-and-egg exception — it cannot
live in the state it backs — so create it **once, by hand**, before the first `init`:

```bash
gcloud storage buckets create gs://bonfire-servers-tfstate \
  --project <PROJECT> --location us-east1 --uniform-bucket-level-access
gcloud storage buckets update gs://bonfire-servers-tfstate --versioning   # keep state history
```

(If you pick a different name, update the `bucket` in `versions.tf`.)

## Usage

```bash
cd infra/gcp
cp terraform.tfvars.example terraform.tfvars   # fill in project_id + save_bucket_name
terraform init
terraform plan                                  # dry, safe to run anytime
# terraform apply                               # BATCHED + BILLABLE — run with the cloud verification
```

`plan` is dry and reviewable now; `apply` touches the real project, so it is **batched** with the
deferred Milestone 3/4 cloud run, consistent with the project's "real I/O is integration-only" discipline.

## Adopting existing resources (`import`)

Some resources already exist from Milestone 3 and must be **imported**, never recreated:

- The save bucket (created 2026-06-23) — always import it, so a `destroy` can never wipe saved worlds:

  ```bash
  terraform import google_storage_bucket.saves <SAVE_BUCKET_NAME>
  ```

- Already-enabled APIs (Compute, Storage) — optional; enabling an already-enabled API is a no-op, so a
  plain `apply` is also fine. To import instead:

  ```bash
  terraform import 'google_project_service.enabled["compute.googleapis.com"]' <PROJECT>/compute.googleapis.com
  ```

The SA, custom role, and firewall rule were specified in the runbook but not yet created (the cloud run is
deferred), so `apply` creates them — nothing to import there. After the first `apply`, run `plan` again
and confirm it is clean (no drift).

## Files

| File | What it provisions |
|------|--------------------|
| `versions.tf` | Terraform/provider pins + GCS state backend |
| `variables.tf` / `terraform.tfvars.example` | Inputs (generic defaults match the adapter) |
| `providers.tf` | The `google` provider |
| `apis.tf` | Enabled service APIs |
| `storage.tf` | The world-save bucket + the separate (throwaway) heartbeat bucket |
| `iam.tf` | VM service account + self-stop role + heartbeat-write on the heartbeat bucket only |
| `firewall.tf` | The `udp:8211` game rule (REST/RCON stay closed) |
| `registry.tf` | Artifact Registry repository for the platform images (pushed by the operator, not Terraform) |
| `watchdog.tf` | The sweep plane (ADR 0013 D3/D4): runtime + invoker SAs, their IAM, the Cloud Run service, the Scheduler job |
| `discord.tf` | The Discord front door (ADR 0014): runtime SA (compute + actAs the VM SA + buckets), public Cloud Run service (Ed25519 in-app auth, CPU always allocated) |
| `outputs.tf` | Values the composition roots consume (SA emails, buckets, service URLs, image repo) |

## Watchdog notes (increment 2)

- **Ordering at apply time:** the Cloud Run service references `watchdog_image`, so build + push the
  watchdog image first (see `apps/bonfire-watchdog/README.md`; the `image_repository` output gives the
  push prefix — the repository itself can be applied on its own with `-target` if needed).
- **Auth model:** the service is network-open but IAM-closed — only the invoker SA holds `run.invoker`,
  and the Scheduler authenticates with an OIDC token minted as that SA. The app has no token logic.
- **The runtime SA is the external actor** (ADR 0010 D4): `compute.instanceAdmin.v1` at project level
  (stop leaks; create/destroy the hibernate reader worker; push the `gcloud compute ssh` key),
  `objectUser` on the save bucket (write archives), `objectViewer` on the heartbeat bucket. Distinct
  from the game-VM SA, which keeps its stop+get-only posture.
- **SSH dependency:** the hibernate path SSHes into the reader worker over its public IP; on the default
  network this rides the pre-created `default-allow-ssh` rule. A hardened custom network must allow
  `tcp:22` to the reader (or the batched run will surface it).
