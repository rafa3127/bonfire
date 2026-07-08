# `infra/` — Bonfire platform infrastructure (Terraform)

Reproducible provisioning of the **static** GCP platform, per **ADR 0013**, laid out per **ADR 0015**
as reusable **modules** composed by independent **deployments** — the same hexagonal split the
codebase uses:

```
infra/
├── modules/                  # the pieces (like packages/adapters/*) — never applied directly
│   ├── platform/             #   APIs, saves+heartbeats buckets, VM SA + self-stop role, firewall, registry
│   ├── watchdog/             #   the sweep plane: runtime+invoker SAs, Cloud Run, Scheduler (ADR 0013)
│   └── discord-frontdoor/    #   the Discord control plane: SA + IAM + public Cloud Run (ADR 0014)
└── deployments/              # the composition roots (like apps/*) — ONE state, ONE `apply` each
    ├── big-school/           #   the original deployment (master's-presentation Discord channel)
    └── lpc/                  #   the LPC friends-group deployment (own project; not yet applied)
```

**One deployment = one state = one `terraform apply`.** Modules are never applied separately — the
deployment root composes them and Terraform materializes the whole graph. Deployments are fully
independent: applying or destroying one cannot touch another (ADR 0015 D2).

## Ownership boundary (ADR 0013 D2) — unchanged

- **Terraform owns what exists when no server is lit** — APIs, buckets, SAs + custom role, firewall,
  registry, watchdog, front doors.
- **The compute adapter owns the ephemeral per-server resources** — the VM and its data disk, created
  at `kindle`/`wake` and destroyed at `hibernate`; the per-instance stop+get IAM binding is applied by
  `GceCompute.provision`.

## Day-to-day usage

```bash
cd infra/deployments/big-school
terraform plan                 # dry, safe anytime
terraform plan -out tfplan && terraform apply tfplan   # reviewed apply
```

Change config → edit that deployment's `terraform.tfvars` → apply. Changes to the **game** container's
env (server name, passwords, `SERVER_*`) additionally need the VM re-provisioned (`hibernate` →
`light`): its env is baked into the instance metadata at provision time.

Each deployment pins its own image tags in its tfvars — deployments upgrade independently (ADR 0015
D5): a stable deployment can stay on an older tag while another rides the latest.

## Bootstrapping a NEW deployment (once per deployment)

1. **Project + billing** (recommended: one GCP project per deployment — separate billing, zero name
   collisions): create the project, link a billing account.
2. **State bucket** (the chicken-and-egg exception — it cannot live in the state it backs):

   ```bash
   gcloud storage buckets create gs://<deployment>-tfstate \
     --project <PROJECT> --location us-east1 --uniform-bucket-level-access
   gcloud storage buckets update gs://<deployment>-tfstate --versioning
   ```

3. **The deployment directory**: copy an existing one (minus `moved.tf` and `terraform.tfvars`), set
   the backend bucket in `versions.tf`, fill `terraform.tfvars` from the `.example`.
4. **Registry first, then images, then everything**:

   ```bash
   terraform init
   terraform apply -target=module.platform     # APIs + buckets + registry exist
   docker build/push agent, watchdog, discord  # to the `image_repository` output prefix
   terraform apply                             # the full graph; plan clean afterwards
   ```

5. **The front door's Discord application** (one application = one Interactions Endpoint URL, so each
   deployment needs its own): create it in the Developer Portal, set the Interactions Endpoint URL to
   `<discord_url output>/interactions`, install it in the guild, register the commands
   (`pnpm --filter palworld-discord-gce register`).

## Same-project coexistence (possible, not recommended)

Two deployments CAN share a project, but every global-per-project name must then be overridden in the
second one's tfvars: SA account ids, service names, the firewall rule name, the custom role id (GCP
role ids forbid dashes), `image_repository_id`, `game_network_tag` (the watchdog sweeps by tag — a
shared tag would sweep the other deployment's VMs) and `instance_name`. Own-project avoids all of it.

## Migration note (2026-07-08)

`big-school` IS the former single-root `infra/gcp` configuration: same backend bucket and prefix, and
`moved.tf` maps every resource to its module address (ADR 0015 D3) — the migration was pure state
bookkeeping, validated by a clean plan. The save bucket predates Terraform and was adopted with
`terraform import` (Milestone 3); it must never be recreated (`force_destroy = false` guards it).

## Watchdog notes (from the live runs)

- **Auth model:** the service is network-open but IAM-closed — only the invoker SA holds
  `run.invoker`; the Scheduler authenticates with an OIDC token. The app has no token logic.
- **The runtime SA is the external actor** (ADR 0010 D4): `compute.instanceAdmin.v1` at project
  level, `objectUser` on saves, `objectViewer` on heartbeats. Distinct from the game-VM SA
  (stop+get self, heartbeat write only).
- **SSH dependency:** the hibernate path SSHes into the reader worker over its public IP; on the
  default network this rides the pre-created `default-allow-ssh` rule.
