---
status: accepted
date: 2026-07-08
refines: 0013-reproducible-infra-and-idle-leak-watchdog
---

# ADR 0015 — Deployments as Terraform composition roots

## Context

ADR 0013 made the static footprint reproducible, but as **one root module with one state**: everything
lives flat under `infra/gcp/` (`apis.tf`, `storage.tf`, `iam.tf`, `firewall.tf`, `registry.tf`,
`watchdog.tf`, `discord.tf`), backed by a single `backend "gcs"` in the `bonfire-servers-tfstate`
bucket. That structure encodes an assumption we now need to drop: that there is exactly **one
deployment** of the platform.

The new requirements:

- **Multiple fully-independent deployments** of the whole platform — e.g. one per player group — each
  with its own buckets, service accounts, watchdog, and front door, possibly in **different GCP
  projects** so billing is cleanly separated per group.
- **Alternative comms front doors** in the future (e.g. a Telegram service instead of Discord), which
  must be able to plug into a deployment without the rest of the platform noticing.

The current layout cannot express this. Pointing two `terraform.tfvars` files at the one root does not
create two deployments — both applies write to the **same state**, so the second simply overwrites the
first (Terraform sees renamed resources, not new ones). Terraform **workspaces** give separate states
but share the root's resource addresses and literal names, so two workspaces in one project collide on
global names (buckets, service account ids, the custom role id), and the "shared platform, per-workspace
variation" model workspaces are built for is exactly what we do *not* want — each deployment must own
its whole platform.

This ADR records how the single root becomes a library of modules plus per-deployment composition
roots, without touching any real infrastructure in the migration.

## Decision

### D1 — Mirror the codebase's hexagonal split in Terraform: modules are adapters, deployments are apps

The Terraform tree adopts the same shape as the TypeScript workspace. `infra/modules/*` are **reusable,
deployment-agnostic pieces** — the infrastructure analogue of `packages/adapters/*` — and
`infra/deployments/<name>/` are **thin composition roots** that wire them together, the analogue of
`apps/*`. Three modules, cut along the existing responsibility seams:

- **`platform`** — the substrate every deployment needs regardless of front door: enabled APIs, the
  saves and heartbeats buckets, the VM service account + the self-stop custom role (with the heartbeat
  write and log-writer grants), the game/query UDP firewall rule, and the Artifact Registry repository
  (+ the VM's repo-scoped image-pull grant).
- **`watchdog`** — the external sweep plane of ADR 0013: runtime + invoker service accounts, their IAM,
  the Cloud Run service, the Cloud Scheduler job.
- **`discord-frontdoor`** — the ADR 0014 front door: runtime service account, its IAM (compute,
  actAs-VM-SA, archive, heartbeat), and the public Cloud Run webhook service.

A deployment root composes `platform` + `watchdog` + **one or more front doors**, passing the
platform's outputs (bucket names, SA emails, the role id) into the dependent modules. **One
`terraform apply` per deployment materializes the whole graph** — modules are internal structure, never
applied on their own. The ownership boundary of ADR 0013 D2 is unchanged: modules own the static
platform; the adapters keep owning the ephemeral per-server VMs and disks.

### D2 — One deployment = one state

Each deployment directory carries its **own `backend "gcs"` block**. Terraform backend config cannot
interpolate variables, so the state bucket and prefix are hardcoded per root — which is not a
limitation here but **the point**: independence is structural, not conventional. `terraform apply` (or
`destroy`) inside one deployment *cannot* touch another's resources, because the other's state is not
even reachable from that root. A cross-project deployment is just a different `project_id` in that
deployment's tfvars plus its own tfstate bucket in that project. The state bucket keeps the
chicken-and-egg bootstrap ADR 0013 D1 already accepted (a bucket cannot live in the state it backs); it
stays a one-command manual step, documented in the deployment runbook.

### D3 — Migration by `moved` blocks, verified by a clean plan

Extracting the existing `infra/gcp/` resources into modules changes every resource's **state address**
(`google_storage_bucket.saves` becomes `module.platform.google_storage_bucket.saves`, and so on).
Without intervention Terraform would plan destroy + create on live, precious resources — including the
saves bucket. `moved` blocks in the migrated deployment root make the refactor **pure state
bookkeeping**: Terraform rebinds each address without touching GCP. The acceptance bar is explicit and
binary: after the migration, `terraform plan` in the migrated deployment must report **"No changes"**.
Anything else means the refactor altered real infrastructure and is rejected.

### D4 — Names parameterized, with today's values as defaults

Two deployments in the **same** project must not collide on names, so every literal name in the current
root becomes an **explicit module variable**: service account ids (`bonfire-vm`, `bonfire-watchdog` —
`-invoker` is appended — `bonfire-discord`), the firewall rule name (`bonfire-game-udp`), the network
tag (`bonfire-game` — the watchdog sweeps by it, so a shared tag would sweep the other deployment's
VMs), the Cloud Run service names, the Scheduler job name, the registry id, the custom role id
(`bonfireVmSelfStop` — GCP role ids allow only `[a-zA-Z0-9_.]`, no dashes, one reason a mechanical
`name_prefix` derivation was rejected in favour of plain per-name variables), and the front door's
`instance_name` (the VM/archive/heartbeat key).

The defaults are **today's live names**, so the migrated deployment sets nothing and every resource
keeps its exact name — which is what lets D3's `moved` blocks suffice with no rename churn. A second
deployment in the same project overrides the colliding names (and the bucket names, which are globally
unique regardless of project) to coexist — though **own-project remains the recommended shape**, where
every default just works.

### D5 — Per-deployment Artifact Registry and images

Each deployment owns its **own registry** (it is part of the `platform` module) and gets the agent /
watchdog / front-door images **pushed to it**. This keeps a deployment fully self-contained — nothing
in project B references project A — and keeps billing cleanly separated; duplicated image storage is
negligible cost. It also decouples upgrade cadence: each deployment pins its **own image tags in its
tfvars**, so a stable deployment can stay on an older tag while another rides the latest. The
alternative — one central registry with cross-project reader grants — is rejected: it couples every
deployment to one project's existence and IAM, and muddies exactly the billing separation that
motivates cross-project deployments.

### D6 — What is committed vs ignored

- **Committed:** all `.tf` — modules *and* deployment roots (a deployment root is code: it records
  which modules compose this deployment and where its state lives); each root's `.terraform.lock.hcl`
  (reproducible provider versions); a `terraform.tfvars.example` per deployment documenting the shape.
- **Ignored:** each deployment's real `terraform.tfvars` — it carries secrets (`admin_password`, the
  Discord webhook URL). Local gitignored tfvars is the **accepted end state**, not an interim one:
  the Secret Manager follow-up was closed as won't-do (ADR 0014 amendment, 2026-07-09);
  `.terraform/` directories; local state and plan files.

## Alternatives considered

- **N tfvars files against the one root/state.** Rejected: with one state, applying the second tfvars
  does not create a second deployment — it *rewrites the first into the second*. This is the failure
  mode that motivated the ADR, not a design option.
- **Terraform workspaces.** Rejected: workspaces separate state but share the root, so every workspace
  plans the same literal resource names — global names (buckets, SA ids, the role id) collide in the
  same project, and parameterizing names per workspace re-implements D4 with worse ergonomics. And
  since each deployment needs its *own whole platform*, "shared root, per-workspace delta" — the case
  workspaces exist for — is precisely absent here.
- **`for_each` over a servers map inside one deployment.** *Not* rejected as a mechanism — several game
  servers sharing one platform and one bill remains an available evolution **inside** a deployment. But
  it answers a different question: intra-deployment multiplicity, not deployment independence (one
  state, one project, one blast radius). So it is orthogonal to, not the answer to, this ADR.
- **Central image registry with cross-project reader grants.** Rejected per D5: cross-project coupling
  and muddied billing for a saving (deduplicated image storage) that is negligible.

## Consequences

- Day-to-day deployment UX is unchanged: `cd infra/deployments/<name>`, `terraform apply` — one
  command still materializes (or updates) the whole deployment.
- The existing footprint migrates with **zero infrastructure changes** (D3): module extraction +
  `moved` blocks + default names, gated on a "No changes" plan.
- Bootstrapping a **new** deployment is a short runbook, not an apply: create the state bucket (the
  D2 chicken-and-egg), write tfvars, `terraform init`, a **targeted apply of the platform module** so
  the registry exists, push the images to it, then the full apply, then front-door registration (e.g.
  the Discord interactions endpoint). The runbook lives with the deployments.
- The **front-door module boundary is the extension point**: a future `telegram-frontdoor` module is a
  sibling of `discord-frontdoor` that a deployment root composes in — the platform and watchdog modules
  never notice, mirroring how a comms adapter swaps behind a port in the codebase.
- N deployments means **N tfvars files to maintain** (and N image pushes on upgrade, per D5). That is
  the accepted cost of N genuinely independent instances — it is the independence, seen from the
  maintenance side.
