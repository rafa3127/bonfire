---
status: accepted
date: 2026-07-07
refines: 0011-in-vm-agent-deployment-iam-firewall, 0012-communication-control-plane-topology, 0013-reproducible-infra-and-idle-leak-watchdog
---

# ADR 0014 — The Discord front door's cloud host: Cloud Run, Ed25519, and cold hibernate

## Context

ADR 0012 designed the Discord communicator and deliberately left its production host loose: "a
scale-to-zero webhook host (Cloud Run/Function); a Vercel-style fallback". The adapter
(`@bonfire/comms-discord`) and its local proof (`apps/palworld-discord-local`, a gateway client) are
built and verified; what remains is the always-available, request-driven cloud host (ADR 0012 D1) that
receives Discord's interaction webhooks and drives the GCE slice.

Building it surfaces three decisions the earlier ADRs did not pin down: which host, how requests are
authenticated, and what `hibernate` can honestly mean when invoked from outside the VM.

## Decision

### D1 — Host: Cloud Run, with our own image

The host is **Cloud Run**, deployed from a repo-owned Dockerfile — not Cloud Functions, not Vercel.

- **Credentials decide it.** The handler executes use-cases against GCP (`powerOn`, `wake`, archive and
  heartbeat reads). Inside GCP that is ADC against the metadata server — the service runs as a service
  account and no key material exists. Hosting outside GCP (Vercel) would mean exporting a long-lived
  service-account key into a second platform's secret store (exactly the exposure this project has
  consistently refused) or wiring workload identity federation, which costs more than the host itself.
- **The wake path needs our image.** `/bonfire light` over a hibernated server runs `wake` →
  `importState` → the ephemeral reader → `gcloud compute ssh` (ADR 0009). That requires the Google
  Cloud CLI *inside* the serving container — the exact problem already solved for the watchdog
  (ADR 0013): Cloud Run accepts an arbitrary image; Cloud Functions builds its own from source
  (buildpacks) and offers no such control.
- **One platform, one IaC.** The footprint is a third Terraform increment reusing the watchdog's
  pieces (service, runtime SA, image repo). Vercel would add a second platform, secret store and
  deploy pipeline for one function.

Vercel remains what ADR 0012 called it — the fallback if GCP hosting proved painful. The watchdog
proved it is not. The adapter stays transport-agnostic: this ADR chooses a composition root, nothing
in `@bonfire/comms-discord` knows where it runs.

### D2 — Authentication: IAM-open, Ed25519 in-app

Unlike the watchdog (OIDC enforced by Cloud Run IAM, zero auth in-app), Discord cannot present OIDC
tokens: its interactions contract is a public HTTPS endpoint plus a mandatory **Ed25519 signature on
every request** (`X-Signature-Ed25519` / `X-Signature-Timestamp` over the raw body, against the
application's public key), including a PING/PONG handshake Discord uses to validate the endpoint.

So this service inverts the watchdog's model: `run.invoker` is granted to `allUsers` at the IAM layer,
and **the app verifies the signature on every request** — an unsigned or mis-signed request is
rejected before any parsing. Verification uses `node:crypto` (Ed25519 is built in); no third-party
auth dependency. The admin tier keeps its second, application-level gate: the member's permission
bitfield is checked server-side (as the local proof already does), independent of Discord's own
command-permission gating.

### D3 — The D6 ack model, serverless edition

The local proof acked with the gateway's `deferReply`. The webhook equivalent: the HTTP response to
the interaction is an immediate **DEFERRED (type 5)** — inside Discord's 3s window — and the outcome
is delivered by PATCHing the interaction's `@original` message via its token (no bot token needed).
The "ready to join" announcement stays out-of-band on the channel webhook (no 15-minute limit),
produced by the same in-process readiness watcher the local proof built, pointed at the VM's dynamic
address once it surfaces.

That watcher runs *after* the HTTP response, which on Cloud Run's default request-based billing means
a throttled CPU. The service therefore runs with **instance-based billing (CPU always allocated) and
max one instance, scaling to zero** — the instance stays fully powered while an ignition completes
(minutes), then drains away. At this usage the cost difference is cents. Known residual: Cloud Run may
reap the idle instance before a very long readiness watch concludes; the announcement is best-effort
by design (D6), and the game's actual state is always queryable via `/bonfire status`.

### D4 — Hibernate from the cloud is COLD (compose `coldStore`, trust the autosave)

The `CommandHandler`'s graceful hibernate calls the game's REST (`save → shutdown`) before archiving.
From the cloud host that path **cannot exist**: the game REST is firewalled to loopback (ADR 0011 D3)
and the in-VM agent is autonomous-pure — it accepts no inbound commands (ADR 0012 D1). No external
control plane can request a graceful save, by construction.

So the cloud host's `/bonfire-admin hibernate` composes the core **`coldStore`** use-case (ADR 0013:
idempotent `powerOff` → export → archive → destroy) and relies on the game's autosave — exactly the
semantics the watchdog's auto-hibernate already has, and the same trust `/bonfire-admin rest` was
already documented with (ADR 0012 D5.2). The handler gains an explicit **hibernate mode**
(`'graceful' | 'cold'`) chosen by the composition root; the reply and help text say honestly which
one the operator got. Graceful save-and-shutdown remains exclusively the in-VM agent's (auto-rest)
and the true-local slice's (where REST is reachable).

**Known tension, recorded:** `palworld-gce`'s CLI `hibernate` still uses the graceful path against
the VM's public address, which the ADR 0011 firewall blocks. It predates the firewall follow-up and
is an operator dev tool; when it bites, the options are an operator-IP allowlist or the same cold
mode. Not resolved here.

## Alternatives considered

- **Cloud Functions (gen2).** Managed source builds; no control over the runtime image, so no gcloud
  CLI for the wake path. Rejected — it is Cloud Run underneath with less control. (D1)
- **Vercel host.** Requires exporting GCP credentials or federation plumbing; second platform for one
  endpoint. Kept as the anticipated-but-unused fallback. (D1)
- **Opening the game REST to the control plane** (to keep graceful hibernate). A stable egress
  identity for Cloud Run means a VPC connector + NAT, and it re-exposes the plaintext Basic-auth REST
  that the ADR 0011 firewall deliberately closed. Rejected: autosave-backed cold semantics cost less
  than that surface. (D4)
- **A bot-gateway host in the cloud** (the local proof's model, always-on). A resident gateway client
  needs a permanently running instance — scale-to-zero is the point of the front door (ADR 0012 D2).
  Rejected for production; it remains the right dev-loop shape.

## Consequences

- `@bonfire/comms-discord` gains: Ed25519 request verification (`node:crypto`), the hibernate mode on
  the `CommandHandler` (+ per-mode help wording), and absorbs the previously app-local pure modules
  the cloud host also needs (the readiness watcher, the registration payload mapping) — all gated.
- A new composition root `apps/palworld-discord-gce`: raw-body webhook server (verify → PING/PONG →
  defer → handle → PATCH `@original`), wired to `GceCompute + GcsArchive + GcsHeartbeat + PalworldServer`,
  with the watchdog's Dockerfile pattern (gcloud CLI inside).
- Terraform increment 3: the service (public invoker, instance-based billing, max 1), its runtime SA
  (compute admin + `actAs` the VM SA for provision + saves write + heartbeat read). Discord secrets
  ride as env (they live in the access-controlled state bucket); Secret Manager was considered and
  rejected — see the 2026-07-09 amendment below.
- Registering the Discord application's interactions endpoint URL (Dev Portal) and the slash commands
  is operator work in the batched cloud run's runbook.

## Amendment (2026-07-09) — the Secret Manager follow-up is closed as won't-do

The follow-up this ADR recorded ("Discord secrets ride as env for now; Secret Manager is the
recorded follow-up") is **deliberately not implemented**. Secrets stay in each deployment's local,
gitignored `terraform.tfvars` (ADR 0015 D6) and reach the services as env vars via Terraform.

Why Secret Manager buys ~nothing here:

1. **It would not move the actual security boundary.** Terraform would read the secrets as data
   sources, so they would land in **plaintext in the tfstate anyway** — the boundary is, and would
   remain, access control on the state bucket. Getting real value out of Secret Manager requires the
   *services* to read secrets at runtime (bypassing Terraform), a refactor with no payoff at this
   project's threat level.
2. **The secrets are low-value and regenerable in minutes.** `admin_password` is a game-server admin
   password (rotate it); the webhook URL is recreated from the Discord channel settings. The blast
   radius of a leak is "someone can admin a Palworld server", not credentials to the platform.
3. **Single operator.** The tfvars files live on one operator's machine; there is no secret-sharing
   problem for a manager to solve.

**Review triggers** (any of these reopens the decision): a second human operator needs to run
applies; a secret of real value enters the platform (e.g. a paid-API key); or a service starts
reading secrets at runtime for unrelated reasons, making the plaintext-in-state argument moot.
