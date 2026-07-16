# palworld-discord-gce

The Discord front door's **cloud host** (ADR 0014): a Cloud Run webhook service receiving Discord
interactions and driving the GCE slice through the `@bonfire/comms-discord` adapter — the external,
always-available, request-driven control plane of ADR 0012 D1. The local twin
(`apps/palworld-discord-local`) hosts the same handler behind a gateway client; this one hosts it
behind Discord's interactions webhook.

## Surface & auth (ADR 0014 D2, ADR 0018 D2)

| Route | Behaviour |
|-------|-----------|
| `POST /interactions` | Discord's interactions endpoint: Ed25519-verify → PING/PONG → route → DEFERRED ack → fire-and-forget the parsed command to our own `/work`. |
| `POST /work` | The self-addressed work request: OIDC-verify (our own runtime SA only) → run the use-case → PATCH `@original` → 200. The request's duration IS the billed work (request-based billing, ADR 0018 D3). |
| `GET /health` | Liveness probe. |

Discord cannot present OIDC, so the service is **public at the IAM layer** and **every request is
Ed25519-verified in-app** against `DISCORD_PUBLIC_KEY` (over the exact raw body). Unsigned or
mis-signed requests get a 401 before any parsing. The admin tier is additionally gated server-side by
the member's Manage Server permission (mirroring the registration-side gate). `/work` inverts it:
Ed25519 means nothing there — it accepts only a Google-signed OIDC id-token minted by the service's
own runtime SA (`WORK_INVOKER_SA`), audience `SELF_URL`, and answers a bodyless 401 to anything else.
Without `SELF_URL`/`WORK_INVOKER_SA` configured, `/work` is a 404 and the deferred work runs
in-process after the ack (local/smoke shape).

The "ready to join" announcement is **not this host's job anymore** (ADR 0018 D1): the in-VM agent
posts it on its first `KINDLING → LIT`, through the channel webhook forwarded via the agent env-file
(`DISCORD_CHANNEL_WEBHOOK_URL` + `GAME_PORT`).

## Semantics that differ from the local proof (ADR 0014 D4)

`/bonfire-admin hibernate` is **cold** here: the game REST is firewalled to loopback (ADR 0011) and
the in-VM agent takes no commands, so no external graceful save exists. The handler composes core
`coldStore` (idempotent power-off → export → archive → destroy) and relies on the game's autosave;
the reply and `/bonfire-admin help` say so. Player status (`/status`, `/who`) reads the
agent-published GCS heartbeat, never the REST.

## Configuration (env)

Required: `DISCORD_PUBLIC_KEY`, `DISCORD_APP_ID`, `ADMIN_PASSWORD`, `GCP_PROJECT`, `GCS_BUCKET`,
`HEARTBEAT_BUCKET`. Optional Discord bits: `DISCORD_CHANNEL_WEBHOOK_URL` (forwarded to the in-VM
agent for the ready announcement, ADR 0018 D1), `DISCORD_CHANNEL_ID` (single-entry channel routing).
The work leg (ADR 0018 D2), both-or-neither: `SELF_URL` (the service's own public URL) +
`WORK_INVOKER_SA` (its runtime SA email); unset keeps the deferred work in-process. The GCP/spec
knobs mirror `palworld-gce` (`GCP_ZONE`, `MACHINE_TYPE`, `DATA_DISK_GB`, `AGENT_IMAGE`,
`VM_SERVICE_ACCOUNT`, `INSTANCE_NAME`, ports, session tuning). The heartbeat wiring into the agent
sidecar is unconditional — without it `/status` has nothing to read. `PORT` is injected by Cloud Run.

No bot token at runtime: the deferred-reply PATCH authenticates with the interaction's own token, and
the ready announcement goes through the channel webhook (from the agent). Only the one-shot
registration script needs the bot token:

```bash
pnpm --filter palworld-discord-gce register   # needs DISCORD_BOT_TOKEN, DISCORD_APP_ID, DISCORD_GUILD_ID
```

## Image

```bash
docker build -f apps/palworld-discord-gce/Dockerfile -t <registry>/bonfire/discord:<tag> .
```

Carries the **gcloud CLI + ssh client**: wake and cold hibernate stream the data disk through the
ephemeral reader over `gcloud compute ssh` (ADR 0009) — same live-validation risk as the watchdog.

## Deferred to the batched cloud run

- Deploy (Terraform), then point the Discord application's **Interactions Endpoint URL** at
  `<service-url>/interactions` in the Developer Portal — Discord validates it with a signed PING.
- The service runs request-shaped (`cpu_idle = true`, ADR 0018 D3): confirm live that a
  minutes-long `/work` request (a wake, a cold hibernate) completes under request billing, and that
  the agent's in-VM ready announcement lands after a full first boot (SteamCMD-long).
