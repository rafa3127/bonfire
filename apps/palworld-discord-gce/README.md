# palworld-discord-gce

The Discord front door's **cloud host** (ADR 0014): a Cloud Run webhook service receiving Discord
interactions and driving the GCE slice through the `@bonfire/comms-discord` adapter — the external,
always-available, request-driven control plane of ADR 0012 D1. The local twin
(`apps/palworld-discord-local`) hosts the same handler behind a gateway client; this one hosts it
behind Discord's interactions webhook.

## Surface & auth (ADR 0014 D2)

| Route | Behaviour |
|-------|-----------|
| `POST /interactions` | Discord's interactions endpoint: Ed25519-verify → PING/PONG → route → DEFERRED ack → handle → PATCH `@original`. |
| `GET /healthz` | Liveness probe. |

Discord cannot present OIDC, so the service is **public at the IAM layer** and **every request is
Ed25519-verified in-app** against `DISCORD_PUBLIC_KEY` (over the exact raw body). Unsigned or
mis-signed requests get a 401 before any parsing. The admin tier is additionally gated server-side by
the member's Manage Server permission (mirroring the registration-side gate).

## Semantics that differ from the local proof (ADR 0014 D4)

`/bonfire-admin hibernate` is **cold** here: the game REST is firewalled to loopback (ADR 0011) and
the in-VM agent takes no commands, so no external graceful save exists. The handler composes core
`coldStore` (idempotent power-off → export → archive → destroy) and relies on the game's autosave;
the reply and `/bonfire-admin help` say so. Player status (`/status`, `/who`) reads the
agent-published GCS heartbeat, never the REST.

## Configuration (env)

Required: `DISCORD_PUBLIC_KEY`, `DISCORD_APP_ID`, `ADMIN_PASSWORD`, `GCP_PROJECT`, `GCS_BUCKET`,
`HEARTBEAT_BUCKET`. Optional Discord bits: `DISCORD_CHANNEL_WEBHOOK_URL` (D6 readiness
announcements), `DISCORD_CHANNEL_ID` (single-entry channel routing). The GCP/spec knobs mirror
`palworld-gce` (`GCP_ZONE`, `MACHINE_TYPE`, `DATA_DISK_GB`, `AGENT_IMAGE`, `VM_SERVICE_ACCOUNT`,
`INSTANCE_NAME`, ports, session tuning). The heartbeat wiring into the agent sidecar is
unconditional — without it `/status` has nothing to read. `PORT` is injected by Cloud Run.

No bot token at runtime: the deferred-reply PATCH authenticates with the interaction's own token, and
readiness announcements go through the channel webhook. Only the one-shot registration script needs
the bot token:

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
- The instance keeps its CPU after the ack (instance-based billing, ADR 0014 D3); confirm the
  readiness watcher survives a full first boot (SteamCMD-long) in practice.
