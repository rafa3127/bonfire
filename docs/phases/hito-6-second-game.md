# Milestone 6 — Second game: Astroneer (ADR 0017)

**Claim under test:** a second game integrates as ONE new `GameServerPort` adapter
(`@bonfire/game-astroneer`) + one sibling composition root (`apps/astroneer-local`), with `core`,
`test-support`'s contracts and every existing adapter untouched. Anything that forces a change
outside those two packages **falsifies the milestone** (ADR 0017 D4).

## Built (dry — unit-verified, 100% gate)

- [x] ADR 0017 (game choice, console protocol, connect-per-command transport, grace semantics)
- [x] `@bonfire/game-astroneer`: `parse.ts` (zod at the boundary), `console-client.ts`
      (`AstroneerConsole` transport; real socket impl integration-only), `AstroneerServer`
      (status/players/saveAndShutdown; adapter-owned grace wait; `message` honestly ignored)
- [x] Unit tests + the shared `gameContract` against the fake transport (18 tests)
- [x] `apps/astroneer-local`: config (zod; `ASTRO_SERVER_*` env for barumel/docker-astroneer-server),
      game wiring, CLI (kindle/watch/hibernate/wake/destroy) — structurally identical to
      `palworld-local`
- [x] `git diff` sanity: zero lines changed in `core`, `test-support`, or any existing adapter

## Live verification (requires Docker; first boot downloads the server via SteamCMD under Wine — LONG)

Run: 2026-07-16, Docker Desktop 29.5.3 on Windows 11.

1. **Boot the raw container once** and inspect what the image actually generates:
   `docker run` the image with the `ASTRO_SERVER_*` env; after boot, read
   `Astro/Saved/Config/WindowsServer/AstroServerSettings.ini` on the volume.
   - [x] **The recorded risk, resolved (worst case, handled):** the image's `initConfig.js` only
         maps `ASTRO_SERVER_*` vars — `CONSOLE_PORT`/`CONSOLE_PASSWORD` are ignored, and the
         generated INI ships `ConsolePassword=` (empty) with no `ConsolePort` → console OFF by
         default. Fix is composition-only: set `ConsolePassword` in the INI **with the server
         stopped** (it rewrites the INI on shutdown). Empirically the console then listens on
         **1234 = the game's default port**; an explicit `ConsolePort` line we added was dropped
         by the server's own INI rewrite, so a non-1234 `CONSOLE_PORT` would NOT survive — pin
         `CONSOLE_PORT=1234` unless a better mechanism appears.
2. **Adapter vs live console** (`pnpm test:integration` with `BONFIRE_ASTRONEER_CONSOLE_PORT` +
   `BONFIRE_ASTRONEER_CONSOLE_PASSWORD` exported):
   - [x] the shared `gameContract` passes against the real console — 3/3 (status/players/
         save+shutdown), 677ms. The contract's `saveAndShutdown` genuinely stops the game
         (`EXITREQUEST` marker appears in `Saved/`).
3. **The slice end-to-end** (`node --env-file=apps/astroneer-local/.env apps/astroneer-local/dist/main.js …`):
   - [x] `kindle astroneer` → container up → `DARK → KINDLING → LIT` (154s warm boot on a seeded
         volume; ~3 min including SteamCMD validate)
   - [ ] join from a real client → `who` sees the player — **BLOCKED by test-network NAT** (see
         defect 6: the client validates the add-server URL against the server's registered public
         address; joining needs the game UDP port forwarded on the router, impossible from the
         café network this run happened on). Superseded by the Milestone-6 cloud run (a GCE VM has
         a real public IP), or re-run from a network whose router you control.
   - [x] auto-**rest** fires after the ember grace (the same WatchEngine, untouched):
         `LIT → EMBERS → [going-dark reason=idle] → DOUSING → DARK` observed; the graceful save
         ran (fresh `SAVE_1$….savegame` timestamped mid-dousing). Caveat: dousing always ends in
         the domain's forced-powerOff fallback — see defect 8.
   - [x] `hibernate astroneer` → 2.6G archive in `.bonfire/archives`, container+volume destroyed
         (57s)
   - [x] `wake astroneer` → world restored intact — **byte-exact**: the savegame's md5 inside the
         archive tar equals the md5 on the restored volume (2m12s)
4. **Defects & gotchas recorded** (the hito-3/4/5 runbooks' discipline):
   1. **SteamCMD flaps kill the boot and the image never retries**: transient
      `Missing configuration` / `state 0x602` errors abort `app_update`; the entrypoint plows on,
      tries to launch a missing binary and the container exits(1). Re-`powerOn` resumes the
      download. Budget several restarts for a cold first boot (the domain's KINDLE timeout treats
      exit as `Stopped`, not `Failed`, since the 2026-07-07 fix — but nothing re-powers-on
      automatically during KINDLING).
   2. **Mount the volume at `/astroneer` (whole install), never deeper**: the image bakes
      `/astroneer` steam-owned and its entrypoint never chowns; mounting at
      `/astroneer/Astro/Saved` makes docker create root-owned parents and SteamCMD's commit dies
      with `Missing file permissions` (surfaces as the misleading `0x602`). Bonus of the wide
      mount: binaries persist → re-kindles skip the 2.65GB download.
   3. `docker cp INTO a container leaves the file root-owned` → the image's `initConfig.js`
      (running as steam) crashes with EACCES on the next boot. Re-chown after any manual INI
      surgery.
   4. **A docker-published port accepting TCP is NOT readiness**: docker-proxy listens on the
      host from container start even when nothing listens inside. Probe from inside the container
      (or speak the protocol) instead.
   5. **The server rewrites `AstroServerSettings.ini` on shutdown** (and drops keys it considers
      default) → edit the INI only with the server stopped; expect cosmetic churn.
   6. **A private/LAN `PublicIP` kills the server ~60s after boot** (deterministic; reproduced
      twice — process exits silently ~20s after the console comes up, container keeps running via
      the sidecar). Leave the image's WAN auto-resolve in place; LAN clients must join through the
      WAN address (router port-forward + NAT hairpin).
   7. **The Wine server writes no UE log files** (`Saved/Logs` stays empty, nothing in the Proton
      prefix) — diagnose via the console, the image's stdout and process liveness, not logs.
   8. **The image's sidecar (backup/health node process) keeps the container alive after the game
      exits** → the domain never observes `Stopped` after a graceful `DSServerShutdown`, so every
      dousing ends in the forced-powerOff fallback (harmless: the save already ran; exit 137 maps
      to `Stopped`). A truly graceful dousing is unreachable with this image.
   9. **`provision` is not adoptive** (found here, affects every compute adapter): engine
      `Kindle` from `DARK` always emits `Provision`, and `DockerCompute.provision` blind-creates →
      HTTP 409 when the stopped container still exists (CLI re-kindle after auto-rest crashes).
      Same latent gap in `GceCompute.provision`/`CommandHandler.kindle` over a stopped VM (the
      Discord `light` path dodges it by calling `powerOn` directly). **RESOLVED (ADR 0020,
      contract-first):** `provision` is now idempotent — it adopts an existing named resource without
      disturbing it. Docker adopts on 409; GCE adopts on ALREADY_EXISTS (GCE path verified in the
      batched cloud run). The `computeContract` grows the idempotent-adopt assertion.

## Cloud run — live defects (2026-08-04, first Astroneer `/bonfire light` on GCE)

The wake orchestration held (archive load → provision → import → powerOn; VM Running with a public IP),
but the game never became joinable. Discrimination ladder run on the live VM (per the 2026-07-08
crossplay postmortem's method): host firewall ✓ (`iptables` opens udp/8777), but nothing listening on
8777 and the game container in a 64× crash-loop. Three defects:

1. **Cross-adapter archive nesting — RESOLVED (ADR 0021), VERIFIED LIVE.** The pre-seeded archive was made
   by `DockerCompute` (getArchive wraps the tree in a top-level `astroneer/` dir) and imported by
   `GceCompute` (extracts contents-at-root), so the install landed at `/<mount>/astroneer/…` — one level
   too deep. The container found an empty install and SteamCMD crash-looped (`state 0x202`). Fix:
   `GceCompute.importState` now un-nests a lone wrapper directory (`buildImportCommand`, gated). Deployed
   in `discord:21` + re-woke: the install came back at the disk root, SteamCMD reported `fully installed`,
   `restarts=0`, and `AstroServer-Win` listened on udp/8777. No re-pack needed.
2. **`astroneer-agent` image broken — REBUILT (`:2`).** The `:1` sidecar failed to start with
   `docker: unable to find user node` (exit 125), so no heartbeat / no ready announcement / **no
   auto-rest**. The Dockerfile is identical to the working `palworld-gce-agent` one → `:1` was a bad build
   (likely the 2026-07-16 pnpm-v11 lockfile churn). Rebuilt + repushed as `:2`, tfvars + deploy updated. No
   source change. **Still to confirm: auto-rest actually fires (heartbeat published, VM self-stops on idle).**
3. **Stale `PublicIP` in the INI (`2.110.132.178`) — was a symptom, SELF-RESOLVED.** The image
   WAN-auto-resolves its public IP at boot; on the crash-loop it never booted, so the archive's baked-in
   value stood. Once (1) let the server boot, the INI correctly showed the VM's real IP. No fix needed.

## Console crossplay — the existential Wine risk, RESOLVED as a hard platform limit (2026-08-04)

The Fase-0 gate risk (Astroneer under Wine + console encryption) is now settled by the live run:

- **Wine cannot do Astroneer's encryption** (missing crypto library), so a Wine-hosted server must run
  **encryption OFF** → it is a **"not preferred" (non-authenticated) server**.
- **PC/Steam ✅ and PlayStation/PS5 ✅ can join** a non-preferred server (PS5 confirmed live). **Xbox ❌
  cannot** — and this is **not fixable at any layer we control**: Microsoft only lets Xbox Astroneer
  clients join servers rented from a **Microsoft-Preferred provider** (Nitrado / Gportal), never a
  self-hosted server.
- **This supersedes the task's Plan B assumption:** a native-Windows compute adapter (`compute-gce-windows`)
  would enable encryption but would **still be self-hosted → still "not preferred" → still no Xbox.** Plan B
  is therefore **abandoned** — it does not achieve the Xbox goal, so it earns nothing.
- **Outcome:** the hexagonal thesis is proven (the Astroneer `GameServerPort` adapter runs end-to-end in the
  cloud, PC + PS5 playable); Xbox players in the group are served by Palworld (whose crossplay works, ADR
  0012-era). Astroneer-on-Xbox is a closed platform limitation, not an open engineering task.

## Explicitly out of scope (follow-ups)

- Cloud composition roots (`astroneer-gce`, a Discord front door for it) — the ADR 0015 platform
  is game-agnostic; this is a deployment exercise once the local slice is green.
- Windows-container or non-Wine hosting experiments — **won't-do:** a self-hosted Windows server is still
  "not preferred", so it does not unlock Xbox (see the console-crossplay section above).
