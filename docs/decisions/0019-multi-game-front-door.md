---
status: accepted
date: 2026-07-16
refines: 0012-communication-control-plane-topology, 0015-deployment-composition-roots, 0017-second-game-astroneer
---

# ADR 0019 — Multi-game front door: a channel→wiring map, and the second game's cloud onboarding via a pre-seeded archive

## Context

Milestone 6's cloud leg brings Astroneer to the platform the Palworld deployments already run
on. One Discord application has ONE Interactions Endpoint URL, so the same Cloud Run service
must serve both games; the single-entry channel routing (`DISCORD_CHANNEL_ID`, interactions
from other channels ignored) was left "to generalize when the second game lands". It landed.

Two Astroneer-specific facts shape the composition (both from the Milestone 6 live run,
recorded in its phase doc): the image's TCP console — our control channel — is OFF until a
`ConsolePassword` reaches the INI on the data volume, and the first SteamCMD boot is a
multi-restart, 2.65 GB affair. Neither belongs in cloud startup plumbing.

## Decision

### D1 — Channel→wiring map in the composition root, one gate per game

The front door routes each interaction by `channel_id` to a per-game wiring: spec,
archive/instance id, heartbeat key, per-game channel webhook, per-game `agentEnv` (each game
ships its own agent image and idle tuning — Astroneer's ember grace is 30 min vs Palworld's
10). Unknown channels stay ignored. The comms adapter is untouched (the routing is wiring,
exactly as the deferred decision predicted); the work request (ADR 0018 D2) carries the game
key so the work leg resumes against the right wiring.

**The operations gate (ADR 0016 D1) becomes per-game**: sagas are per-server facts — a
Palworld wake must gate Palworld's `light`, not Astroneer's.

Config shape: the existing single-game env surface stays as-is (it is the first game), and
the second game arrives as an optional mirrored env group (`ASTRONEER_*`). A symmetric
games-as-JSON refactor is deferred until a third game earns it — two games do not justify
churning every live env var.

### D2 — The second game's cloud onboarding is a wake from a pre-seeded archive

Astroneer's first cloud boot does not run SteamCMD or generate configs: the archive produced
by the LOCAL slice (binaries + world + the console already enabled in the INI) is uploaded to
the deployment's save bucket under the game's archive id, so the first `/bonfire light` is a
plain **wake** — the path every later boot uses anyway. This kills the two first-boot hazards
(console-off INI surgery on a live VM; SteamCMD flap roulette) and live-validates ADR 0006's
portability thesis: the same tarball hydrates a Docker volume locally and a GCE data disk in
the cloud. The game's own boot re-stamps env-derived config (name, owner, passwords, public
IP) from the cloud env; `ConsolePassword` persists in the INI, so the agent's
`CONSOLE_PASSWORD` env must match the archived value.

### D3 — Infra deltas are additive

The platform firewall's game rule opens the union of the deployment's game ports (Palworld
8211 + Astroneer 8777, UDP) for the same network tag — the console TCP port stays closed at
the VPC layer (the agent reaches it over loopback, ADR 0011's stance). Astroneer VMs carry
the deployment's existing tag: the watchdog sweeps them with zero changes (its policy is
game-agnostic by construction). A second agent image (`astroneer-agent`) joins the registry;
`apps/astroneer-gce-agent` mirrors `palworld-gce-agent` with the TCP-console wiring, and
inherits heartbeats and the ready announcement (ADR 0018 D1) by construction.

## Alternatives rejected

- **A second Cloud Run service (or a second Discord app) for Astroneer**: doubles the
  always-available surface and the secret handling for zero isolation gain — one app has one
  endpoint, and the map is a composition-root lookup.
- **Games-as-JSON config now**: symmetric and prettier, but it churns every deployed env var
  while N=2; the mirrored optional group is additive and reversible.
- **Automating the console INI edit in the startup script**: bakes game-specific file surgery
  into generic compute plumbing (the exact thing ADR 0017 kept out of the adapters), for a
  step the pre-seeded archive makes unnecessary.

## Consequences

- `apps/palworld-discord-gce` becomes the multi-game front door in fact; its name is now
  historical — renaming (e.g. `bonfire-discord-gce`) is deliberate follow-up churn, not done
  here.
- The dousing of Astroneer in the cloud always ends in the domain's forced-powerOff fallback
  (the image's sidecar keeps the container alive after the game exits — Milestone 6 phase doc,
  defect 8). Harmless: the save runs first; recorded so nobody chases it as a cloud bug.
- Uploading the local archive is a one-time operator step recorded in the Milestone 6 phase
  doc's cloud section.
