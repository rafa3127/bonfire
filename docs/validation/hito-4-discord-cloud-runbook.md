# Runbook — Milestone 4 batched cloud verification (Discord front door)

**Design:** ADR 0012 / 0014 · **Scope:** the Discord cloud host's live leg. Runs after (and reuses)
the Milestone 3 and 5 runbooks: infra applied, agent image pushed, a real server to drive.
Placeholders: `REGION`, `REPO` (the `image_repository` output).

## 0. Prerequisites

- The Terraform footprint applied through increment 3 (the Discord front door; originally
  `infra/gcp`, since migrated to `infra/deployments/big-school` per ADR 0015) — needs `discord_image`,
  `discord_public_key`, `discord_app_id`, `admin_password` (and ideally `agent_image` +
  `discord_channel_webhook_url`) in `terraform.tfvars`.
- The Discord application from the local proof (bot, guild, channel webhook).

## 1. Build + push the front-door image

```bash
docker build -f apps/palworld-discord-gce/Dockerfile -t REPO/discord:1 .
docker push REPO/discord:1
terraform apply && terraform plan   # plan clean afterwards
```

## 2. Register the endpoint + the commands

1. `terraform output -raw discord_url` → in the **Developer Portal → General Information**, set
   **Interactions Endpoint URL** to `<url>/interactions`. Discord immediately sends a signed PING —
   saving only succeeds if the service verifies and PONGs (this validates the Ed25519 path end to
   end, live).
2. Slash commands (guild-scoped, idempotent):

   ```bash
   pnpm --filter palworld-discord-gce register   # DISCORD_BOT_TOKEN / DISCORD_APP_ID / DISCORD_GUILD_ID
   ```

   If the guild still has the local proof's commands they are simply replaced — same names, same
   tiers. (Run the local register again later to point them back.)

## 3. Drive the lifecycle from Discord — against GCE

The cloud DoD mirrors the local proof, with the cloud semantics of ADR 0014:

1. `/bonfire-admin kindle` → deferred ack ("Kindling…"), VM appears, and — with the channel webhook
   configured — a "ready to join" announcement once the game answers (first boot is SteamCMD-long:
   this exercises the instance-based-billing continuation, risk #2 of the ADR).
2. Join briefly, `/bonfire status` and `/bonfire who` → served from the **GCS heartbeat** (the agent
   publishes it; nothing reaches the firewalled REST).
3. Stop playing → the in-VM agent auto-rests → `/bonfire status` shows Resting; `/bonfire light`
   relights (powerOn path).
4. `/bonfire-admin hibernate` → **cold**: reply says "trusting the autosave"; archive object present,
   VM + disk gone. This exercises `gcloud compute ssh` from inside Cloud Run (risk #1, shared with
   the watchdog).
5. `/bonfire light` on the dark server → wake-from-archive; world intact.
6. Permission gate: a non-Manage-Server member tries `/bonfire-admin rest` → "⛔ That is an admin
   command."; unmapped channel (if `discord_channel_id` is set) → refused.

## What this proves / does not prove

- **Proves:** the Ed25519 verification live (Discord's own PING gate), the deferred-ack → PATCH
  `@original` flow, the full lifecycle from Discord against real GCE/GCS, cold hibernate semantics,
  heartbeat-served status, both permission gates, and the D6 announcement from a scale-to-zero host.
- **Does not prove:** multi-channel/multi-game routing (single-entry by design); behaviour when Cloud
  Run reaps the idle instance mid-readiness-watch (best-effort by design — note it if observed);
  Secret Manager (env-based secrets are the accepted end state — ADR 0014 amendment, 2026-07-09).

## Defects found

_Record here what the run surfaces._

- **2026-07-07 — `/healthz` is a GFE-reserved path** (shared with the watchdog; see the Milestone 5
  runbook). The probe is `/health`. Note the service itself was fine: `POST /interactions` answered
  401 to an unsigned request — the Ed25519 gate verified live before the endpoint was even registered.

- **2026-07-07 — a failed `/bonfire light` left an orphaned RUNNING VM.** Core `wake` provisioned
  BEFORE loading the archive; with an empty bucket the load failed after the VM existed — and GCE
  starts instances on insert, so the orphan sat RUNNING (billing) with the auto-reconciling boot
  installing a fresh world. Fixed contract-first: `wake` now opens the archive before provisioning
  (ADR 0006 amendment), and the gamer `light` additionally answers a plain "no saved world — an admin
  can `/bonfire-admin kindle`" without touching compute (no silent fresh-world fallback: it could
  mask data loss).

- **2026-07-07 — the readiness watcher was blind in the cloud (and watchers stacked).** It probed the
  game REST at the public IP — firewalled by design (ADR 0011) — so every boot "timed out" after 15
  min even against a healthy, joinable server; and a watcher was spawned for EVERY boot intent (even
  failed ones), stacking misleading timeouts. Fixed: `announceWhenReady` takes an injected readiness
  probe (local = REST, cloud = the agent-published heartbeat, ADR 0012 D5.1 — the signal that exists
  precisely because REST is walled), `CommandHandler.handle` reports whether a boot actually started,
  and the cloud host runs at most one watcher at a time.

- **2026-07-08 — Xbox/Game-Pass clients could not join by IP: the server never registered with the
  EOS lobby.** Direct UDP joins are LAN-only for the Microsoft Store client (the local proof worked;
  against the cloud IP it timed out with ZERO UDP arriving — confirmed by tcpdump on the VM while
  probe packets from the same machine DID arrive). The image's crossplay platforms are on by default,
  but `-publiclobby` is gated on `COMMUNITY=true`, which the spec pinned to false since Milestone 1.
  Cloud composition roots now default `COMMUNITY=true` + `SERVER_PASSWORD` (the community listing is
  public); Store clients join via the in-game community browser (search the server name), and the
  password gates entry.

- **2026-07-08 — status/who conflated the VM with the game and made the operator guess** (defect #9,
  promoted from a note to a live pain point). They now report the layers separately from verifiable
  signals — compute state, heartbeat freshness (stale threshold ~3 min), and the game's own online
  flag: "VM up, installing", "game booting — not joinable", "watcher went quiet ~N min ago",
  "joinable — N online (+ the Xbox community-browser hint)". `who` never says "dark" about a running
  VM again. Also observed: the in-process readiness watcher dies silently if Cloud Run reaps the idle
  instance mid-watch (accepted D6 best-effort; the honest `status` is the fallback — a future
  improvement is announcing readiness from the in-VM agent, which cannot be reaped).

- **2026-07-08 — listed but unjoinable: the lobby registration carried `PublicIP=""`**, and the
  per-instance self-stop binding silently regressed on destroy+kindle (instance IAM dies with the
  instance), resuming the save/shutdown/relaunch churn. Fixed together: the startup script appends
  `PUBLIC_IP` from the metadata server at boot (the ephemeral IP cannot be known at provision time),
  and `GceCompute.provision` now binds the self-stop role on every fresh instance
  (`VM_SELF_STOP_ROLE`, wired from Terraform's role id output) — the manual runbook step is gone.

- **2026-07-08 — two one-liners that ate a session:** (a) the PUBLIC_IP append lacked a leading
  newline — the decoded env-file has no trailing one, so `echo >>` glued `PUBLIC_IP` onto
  `REST_API_PORT`'s line and the game saw neither (PublicIP stayed empty; listed-but-timeout
  persisted); now `printf '\nPUBLIC_IP=%s\n'`. (b) The readiness probe trusted any `online:true`
  heartbeat — including the PREVIOUS server's stale object — so the watcher's already-ready guard
  silenced every announcement ever; the probe now requires freshness (<90s), matching the honest
  status' staleness stance.

- **2026-07-08 — the query port (27015/udp) is part of the public surface.** With only the game port
  open, the console/crossplay join negotiation died silently — dropped at the GCP fabric, invisible
  even to tcpdump on the VM (the EOS relay's probes to 8211 DID arrive and went unanswered, which
  pointed the wrong way). Working community-server setups forward both. The firewall rule now opens
  `udp:8211` + `udp:27015`; REST/RCON stay closed (ADR 0011 posture intact).

- **2026-07-08 — the `-EpicApp=PalServer` experiment is disproven and removed.** Upstream evidence:
  the image maintainer's PR (thijsvanloef/palworld-server-docker#460, "update 'EpicApp=Palserver'
  to '-publiclobby' per 1.5.0 changes") shows the flag is merely the pre-1.5.0 spelling of
  `-publiclobby`, which we already pass via `COMMUNITY=true`; the current official launch-arguments
  doc no longer lists it. Live inspection of a running VM found the actual deviation instead: a
  warm-booted container is REUSED, so it announces the previous boot's ephemeral IP to the EOS lobby
  (`PublicIP="35.224.193.151"` in the generated ini while the VM lived at `34.69.136.72`) — exactly
  the listed-but-join-times-out symptom, and equally so when joining by server-name search (the name
  only keys the registry lookup; the join still targets the registered dead address). The re-create
  fix (`docker rm -f` before `docker run`, both containers) is in the startup script per the
  Milestone 5 runbook entry of the same date; the decisive Game-Pass join test against a fresh
  kindle is still pending. Same inspection also flagged the VM boot disk full (`no space left on
  device` pulling an image) — watch it.

- **2026-07-08 — ROOT CAUSE of the whole listed-but-unjoinable saga: COS's HOST firewall.**
  Container-Optimized OS ships its own iptables with `INPUT DROP` accepting only
  lo/ICMP/established/tcp:22 — and with `--network host` docker adds no per-port rules, so every
  inbound game packet died INSIDE the VM while the GCP fabric rule stood open. The trap: tcpdump
  taps BEFORE netfilter, so every capture showed joins "arriving and going unanswered" — which kept
  pointing at the game/EOS instead of the host. Proven live with a clean discriminator ladder: with
  PublicIP fresh (re-create fix), version parity exact (`v0.7.3.90464` both sides), no password, no
  VPN (a first round from the player's VPN egress muddied attribution), a full-UDP 10-min capture
  showed the player's three join bursts reaching 8211 and the server emitting ZERO outbound UDP —
  then `iptables -L INPUT` on the VM showed the DROP policy with no game-port rule. Fix: the startup
  script now opens the host firewall for exactly the spec's UDP ports (`iptables -I INPUT`), TCP
  stays host-closed (ADR 0011 posture), and the query port joins `spec.ports` (both firewalls
  derive from the spec; `QUERY_PORT` also rides to the container so the arg cannot diverge).
  Requires re-provisioning (metadata carries the script): hibernate → light, or destroy → kindle.
  The Game-Pass join test against the reprovisioned server is the remaining confirmation.

- **2026-07-08 — CONFIRMED: first successful Game-Pass join against the cloud server.** After
  `hibernate → light` re-provisioned the VM with the host-firewall fix (discord:15), the player
  joined via the community browser on the first attempt — closing the saga. Also validated in
  production on the same day: a warm boot with a CHANGED ephemeral IP regenerated the ini with the
  fresh address (the container re-create fix working), and the in-VM agent auto-rested the idle VM
  repeatedly throughout the debugging rounds (once mid-diagnosis — the SSH session died under us,
  which is the agent doing its job). Operational notes for future rounds: the IAP tunnel kills
  long-lived silent SSH sessions (keep commands short; run captures detached via a named container
  and fetch promptly), and `tcpdump` is not on COS — use a throwaway `nicolaka/netshoot` container
  with `--net=host`.
