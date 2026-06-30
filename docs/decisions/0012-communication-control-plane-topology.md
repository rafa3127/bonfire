---
status: accepted
date: 2026-06-30
refines: 0008-cloud-runtime-topology-and-control-plane, 0010-control-plane-realization, 0011-in-vm-agent-deployment-iam-firewall
---

# ADR 0012 — Communication control-plane topology: two-tier Discord, request/response front door, decoupled outbound

## Context

Milestone 4 introduces a Discord communicator: the group drives the bonfire from Discord instead of
the console. ADR 0010 D3 explicitly deferred the **external request-driven power-on plane** ("the
external request-driven service" of ADR 0008 D5) *"until there is an inbound channel to host (Discord,
Milestone 4)."* This ADR realizes that plane and fixes the topology of the whole communication path.

Designing it surfaces three hard constraints that reshape the naive "DiscordComms implements
`CommunicationPort`, commands in / notifications out" assumption from the roadmap:

1. **Discord delivers to a single place.** A bot is one identity: in webhook mode one configured
   endpoint URL, in gateway mode one active session per token. Two processes cannot both listen for the
   same bot. So there is exactly **one inbound front door**, not one-per-runtime.

2. **The front door must be the always-available external plane.** `kindle` arrives when the server is
   `DARK` — the VM does not exist, so nothing inside it can receive the command. The listener that turns
   a cold server on must itself always be reachable. Combined with (1): the single front door is the
   external plane; the in-VM agent never receives operator commands.

3. **The inbound shape is request/response, not a stream.** The shell already has two distinct inbound
   surfaces: the in-session stream (`CommunicationPort.receiveCommands`, which a live `WatchEngine`
   drains — see `apps/palworld-local/src/main.ts`) and the one-shot CLI (commander → use-cases, no
   engine). When the server is `DARK` there is no live engine to dispatch to, and a scale-to-zero
   webhook host is request/response (one interaction in, one reply out, then it dies) — it cannot expose
   a long-lived `AsyncIterable<InboundCommand>`. The streaming inbound port is the console/in-session
   model; it does not fit the external Discord front door.

A fourth constraint comes from ADR 0011: the firewall keeps game REST/RCON **private** (only UDP 8211
open; the in-VM agent reaches REST over loopback). So **player-level status** and a **graceful save**
are VM-local capabilities the external front door structurally lacks.

## Decision

### D1 — A single, external, always-available inbound front door; the in-VM agent stays autonomous-only
All operator commands enter through one external request-driven service (the ADR 0008 D5 / 0010 D3 plane,
realized here). The in-VM idle-watch agent (ADR 0010) receives **no** operator commands — it remains a
self-timed watcher that only auto-rests and emits notifications. Forced by constraints (1) and (2).

### D2 — The adapter is transport-agnostic; production targets a scale-to-zero webhook
`DiscordComms` takes its interaction **source injected** (mirroring how `ConsoleComms` takes `lines`),
so the same adapter runs under any host. The production target is an **HTTP-interactions webhook on a
scale-to-zero service** (Cloud Run/Function) — cheapest at idle, on-ethos with Bonfire's "don't pay when
nobody plays." If webhook hosting hits a blocker, the fallback is a small hosted endpoint (e.g. Vercel).
Local development and tests use a gateway dev bot or a fake source — no cloud needed.

### D3 — Outbound notifications are a stateless channel-webhook POST, decoupled from inbound
`notify(DomainNotification)` is a fire-and-forget POST to a Discord **channel webhook** — no bot
connection, no standing session. This decouples outbound from inbound: **whoever produces an event emits
it**. The external function posts kindle/wake/hibernate results; the **in-VM agent** posts `GoingDark`
on auto-rest and player updates — without being the inbound front door. The outbound half is the one
genuinely reusable, channel-agnostic piece.

### D-form — `DiscordComms` = outbound notifier + request/response command handler (core untouched)
Given constraint (3), `DiscordComms` is **not** a streaming `CommunicationPort`. It is two things:
- the **outbound notifier** of D3 (a `notify` over a channel webhook), reusable by the function and the
  agent;
- a **request/response command handler** that maps a slash command → a one-shot **use-case** directly
  (the same `hibernate`/`wake`/kindle orchestrations the commander CLI already calls), with **no live
  engine**.

Because the handler calls use-cases directly rather than feeding `reduce`, the `InboundCommand` enum is
**not** the constraint: `wake`/`hibernate` are already use-cases, so exposing them needs **no change to
`core`**. The streaming `receiveCommands` port stays the in-session/console tool; `core` and all port
contracts are unchanged.

### D4 — Two command tiers, one engine underneath, separated by namespace **and** permission
The same use-cases are exposed through two tiers that differ only in **exposure** and **authorization**,
never in code path:
- **Gamer tier** (everyone in the guild): intent verbs — `/bonfire light`, `/bonfire status`,
  `/bonfire who`. Mechanism is hidden; `light` means "turn it on" (see the implications below).
- **Admin tier** (restricted): raw mechanism under a **separate command namespace** —
  `/bonfire-admin kindle | wake | rest | hibernate | destroy`.

The admin tier is gated two ways: the distinct `/bonfire-admin` namespace makes the destructive verbs
**deliberate to type** (no accidental `/destroy`), and Discord's own permission system
(`default_member_permissions` / a configured `ADMIN_ROLE_ID`) **authorizes** it. Authorization is
Discord's, not ours.

### D5.1 — Player-level status is served from day one via a heartbeat the agent publishes
Because game REST is firewalled (ADR 0011), the external front door cannot query player counts/names
directly. The **in-VM agent publishes a heartbeat** — the domain's existing `PlayerInfo` plus liveness —
to a store both planes can reach (a small GCS object or instance metadata); the **front door reads it**
to serve `/status` and `/who`. The firewall stays closed. This is an **app-level publisher/reader pair**
(injectable + faked), reusing `PlayerInfo` — **not** a new `core` port.

### D5.2 — Graceful rest is automatic-only; manual rest is an explicit admin force-stop
A graceful rest (`save → confirm → shutdown(grace) → powerOff`, the project's golden rule) needs the
loopback REST only the in-VM agent has, so it is intrinsically VM-local. Therefore:
- graceful rest stays **automatic** (the in-VM agent on sustained idle — already built, ADR 0010 D1);
- the **gamer tier has no rest** (shutdown is automatic and graceful);
- the **admin tier** `/bonfire-admin rest` is an explicit **force `powerOff`** from outside — it relies
  on Palworld's autosave and is **documented as non-graceful**. The golden rule is never silently
  violated on the common path.

### D6 — Ack within 3 s; the long operation's result arrives via the channel webhook
A slash command acks immediately (Discord's deferred reply, e.g. "🔥 lighting the bonfire…") because
lifecycle ops take minutes. The operation runs asynchronously and its **result is posted through the D3
channel webhook** (`notify`), **not** the interaction follow-up. This sidesteps Discord's 15-minute
follow-up window and the serverless execution budget, and it means the "server ready at `IP:port`"
message is just another decoupled notification (the `ServerReady` of ADR 0008 D5).

### Implications recorded
- **`/light` resolves hot vs cold.** The handler reads `ComputeState` and dispatches `powerOn` (rested)
  or the `wake` use-case (hibernated), then posts the address via the channel webhook when ready. The
  gamer never sees the kindle/wake distinction.
- **The heartbeat is new build surface** in `palworld-gce-agent` (publish) and the front door (read),
  modeled as an injectable port pair with a fake.

### Scope — what Milestone 4 builds vs what the cloud run defers
Consistent with every prior milestone (build + fakes local first; live cloud batched):
- **Built in Milestone 4, tested locally:** the `DiscordComms` notifier, the request/response command
  handler, the intent→use-case mapping, the two-tier command definitions, and the heartbeat port with
  its fake.
- **Deferred to the batched cloud run:** the live Cloud Function host, the real heartbeat over GCS, and
  the Discord application/command registration.

## Alternatives considered

- **`DiscordComms` implements the full streaming `CommunicationPort` on an always-on gateway host.**
  Keeps the port uniform, but forces a 24/7 billed host (against D2's idle-zero ethos) and still does not
  solve "no engine exists when `DARK`." Rejected.
- **Reshape `core` to a request/response inbound abstraction** (a `CommandHandler` with a reply),
  unifying console and Discord. One clean model, but core surgery (an isolated contract commit) for a
  uniformity the two-runtime split does not actually need. Rejected for now; D-form keeps `core` untouched.
- **Open game REST to the front door** (IAP/narrow egress rule) to serve `/who` directly. Re-opens what
  ADR 0011 deliberately closed. Rejected in favour of the agent-published heartbeat (D5.1).
- **Manual graceful rest via an async signal to the agent** (function writes a "rest now" flag the agent
  polls). Enables graceful manual rest without opening REST, but adds an inbound-to-VM channel and
  plumbing for a path auto-rest already covers gracefully. Deferred; D5.2's admin force-stop is enough.
- **External force `powerOff` for everyone (`/douse` in the gamer tier).** Simplest, but puts a
  non-graceful shutdown on the common path, denting the golden rule. Rejected; force-stop is admin-only.

## Consequences

- The external power-on plane of ADR 0008 D5 / 0010 D3 is now **owned by the Discord front door**: it
  runs the full lifecycle (`kindle`/`wake`/`rest`/`hibernate`/`destroy`) from outside via `GceCompute`
  (the external adapter that already implements the whole `ComputePort`), and authenticates with the
  external-actor service account of ADR 0010 D4 (compute + GCS rights — distinct from the VM's stop+get).
- **`core` and all port contracts are unchanged.** Milestone 4 is adapters + composition: a notifier, a
  request/response handler, the heartbeat pair, and Discord command wiring.
- The in-VM agent gains one outbound responsibility — **publish a heartbeat** (D5.1) and emit its own
  `GoingDark`/player notifications via the channel webhook (D3) — but receives nothing (D1).
- Full auto-hibernate-on-idle remains the Milestone 5 Cloud Scheduler concern (ADR 0010 D2); this ADR
  adds the operator-driven hibernate path through the admin tier, not an automatic one.
