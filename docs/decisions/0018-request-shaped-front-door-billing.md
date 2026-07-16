---
status: accepted
date: 2026-07-16
refines: 0012-communication-control-plane-topology, 0014-discord-front-door-on-cloud-run, 0016-front-door-in-flight-visibility
---

# ADR 0018 — Request-shaped front door: readiness announced from the VM, deferred work carried by a self-addressed request, CPU billed per request

## Context

The Discord front door runs with **`cpu_idle = false`** (instance-based billing): every
interaction spins a Cloud Run instance that keeps a fully-billed vCPU through the ~15-minute
idle window after its last request. That flag is not an accident — ADR 0014 D3 depends on it,
because **everything after the DEFERRED ack runs post-response**:

- the **readiness watcher** (`ready-watch.ts`): polls the GCS heartbeat for up to 15 minutes
  after a boot intent, then posts "ready to join" through the channel webhook;
- the **use-cases themselves**: `kindle` (provision + powerOn), `wake` (import via the
  ephemeral reader — `gcloud compute ssh`, minutes), cold `hibernate` (export, minutes),
  `rest` — all execute after the 3-second ack, inside Discord's 15-minute follow-up window,
  then PATCH the original reply.

With request-based billing (`cpu_idle = true`) the CPU is throttled to near-zero between
requests, so ALL of that post-ack work would starve. With instance-based billing, a handful of
commands per day keeps a full vCPU warm for hours. The bill grows with *idle tails*, not with
work done — the platform's own thesis (pay while it burns, ~zero while dark) applied to
everything except its own front door.

Observation that unlocks the fix: **the longest tail (the readiness watcher) is a probe for a
fact the in-VM agent learns first-hand.** The agent IS the WatchEngine: the `KINDLING → LIT`
transition (core `reduce`, first successful `PlayersObserved`) is the exact "the game accepts
players" moment — observed against `localhost`, no heartbeat round-trip, no dynamic-address
wait (the VM resolves its own external IP from the metadata server). The front door was polling
GCS from outside the wall to learn something the inside already knew.

## Decision

### D1 — The ready announcement moves into the in-VM agent

The agent (`apps/*-gce-agent`) posts the "🔥 ready — join at `<address>`" message through the
channel webhook itself, on its engine's first transition to `LIT`. `DiscordNotifier` was
explicitly designed to be reusable by the function AND the agent (ADR 0012); this cashes that
design in. Wiring, not domain: a comms decorator in the agent's composition root — `core`,
`@bonfire/runtime` and the adapters stay untouched.

- **Inputs**: `DISCORD_CHANNEL_WEBHOOK_URL` (optional — absent means silent, e.g. smoke runs)
  and the game's public port ride the `agentEnv` env-file the front door already composes
  (ADR 0011); the join address is `<external IP from the VM metadata server>:<game port>`.
- **Dedupe is structural**: one agent per VM, one engine, one first-`LIT` per boot — the
  front door's `watchInFlight` gate and its live-found failure modes (stacked watchers, stale
  heartbeats satisfying the first probe) disappear rather than get guarded against.
- **Secret surface**: the webhook token now reaches the instance metadata (the base64
  env-file). Accepted: the game env already carries `ADMIN_PASSWORD`/`SERVER_PASSWORD` through
  the same startup-script metadata — this adds no new exposure class, and the token's blast
  radius is "can post to one channel". (Secret Manager remains the recorded won't-do.)

The front door loses `ready-watch.ts`, the readiness probe, `READY_*` tuning and the notifier;
its `DISCORD_CHANNEL_WEBHOOK_URL` env survives only to be forwarded into `agentEnv`.

### D2 — Deferred work becomes a self-addressed work request

After answering the DEFERRED ack, the front door no longer does the work in the dying
request's shadow: it POSTs the parsed command to **its own public URL** (`POST /work`,
fire-and-forget) and lets a fresh request carry the use-case and the follow-up PATCH. Under
request billing the instance has full CPU **while a request is active** — the work request IS
active for exactly the duration of the work, so a wake's minutes of `gcloud compute ssh` are
billed as minutes of request time instead of an hour of warm instance.

- **Auth**: the service's IAM must stay open for Discord (ADR 0014), so `/work` verifies an
  OIDC ID token minted by the service's own runtime SA (metadata server) — audience = the
  service URL, issuer Google, email = the runtime SA. Ed25519 keeps guarding `/`; `/work`
  rejects anything not signed by ourselves.
- **The operations gate (ADR 0016 D1) still holds**: max-instances stays 1, the ack request
  and its work request land on the same process, `InMemoryOperationsGate` keeps its view. An
  instance death between ack and work loses the saga exactly as it would today.
- Request timeout stays at 60 min (already sized for hibernate).

### D3 — `cpu_idle = true`

With D1 removing the watcher and D2 re-homing the use-case work, nothing runs post-response
anymore; the front door becomes request/response-pure and flips to request billing.
`startup_cpu_boost` stays (the ack race of ADR 0016 D3 is unchanged). Expected cost: cents per
month per deployment — commands bill for milliseconds (ack) plus their actual work minutes.

## Alternatives rejected

- **Move the host to Vercel.** Does not touch the cause (the deferred work costs wherever it
  runs, and serverless-freeze platforms outright kill it); reopens the ADR 0014 forks it
  settled — ADC-native GCP auth becomes an exported SA key, `wake`'s `gcloud compute ssh` has
  no home, and the IaC splits across providers.
- **Delegate manual cold hibernate to the watchdog** (it already owns cold-store for
  stopped-past-grace VMs). Viable and single-owner-clean, but it changes observable semantics
  (a manual hibernate would leave the disk billing for up to grace + scheduler interval
  ≈ 45 min) or demands a new authenticated per-instance endpoint on the watchdog. D2 keeps
  hibernate's immediate semantics for free. Revisit if the front door ever needs to shed its
  gcloud/ssh weight.
- **Cloud Tasks (or Pub/Sub) instead of the self-addressed request.** Adds retry and
  durability the current design explicitly does not promise (a lost saga is already accepted
  behavior), at the price of new infra and IAM. The self-request is one fetch.

## Consequences

- Front door: `ready-watch.ts` deleted; `/work` route + OIDC self-verification added; the
  handler path splits into "ack + enqueue" and "execute + PATCH".
- Agent: gains the announce decorator, `@bonfire/comms-discord` as a dependency, and two
  optional env vars (`DISCORD_CHANNEL_WEBHOOK_URL`, game port for the join address);
  resolves its external IP from the metadata server it already reads.
- `infra/modules/discord-frontdoor`: `cpu_idle = true`; env unchanged in shape (the webhook
  URL now flows through to `agentEnv`).
- The second game's cloud agent (Milestone 6) inherits ready announcements by construction.
- The local hosts (`palworld-discord-local`, `*-local` CLIs) are untouched — their REST is
  reachable, their watcher was never the problem.

## Amendment (2026-07-16, same day): D3 extends to the watchdog

Live billing review after the deploy found the same defect in `infra/modules/watchdog`: the
module never declared `cpu_idle`, the Cloud Run v2 API defaults to always-allocated, and the
15-minute sweep cadence keeps the idle instance warm ~24/7 — a fully-billed vCPU per
deployment doing nothing (this, not the front door, was the fattest line). The watchdog was
always request-shaped by construction (everything happens inside `POST /sweep`, no 3-second
ack race, timeout already 3600s), so the fix is exactly D3: `cpu_idle = true`, no code change.
