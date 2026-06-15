# Glossary

## Domain (Dark Souls theme)

| Term | Meaning |
|---------|-------------|
| **kindle** | Turn on the server (start). Operator command. |
| **rest** | Turn off the server (stop). Operator command. |
| **DARK** | State: server off. |
| **KINDLING** | State: provisioning/starting, not yet playable. |
| **LIT** | State: server running and playable (≥1 player or just ready). |
| **EMBERS** | State: running but idle (0 players), in a grace window before shutting off. |
| **DOUSING** | Transient sub-state: clean shutdown in progress (save+shutdown→powerOff). |
| **reignite** | Returning from EMBERS to LIT because a player joined. |
| **ember grace** | Time with 0 players before automatic shutdown (`emberGraceMs`). |
| **auto-rest** | Automatic shutdown triggered by the inactivity watchdog. |
| **hibernate** | Operator action: clean-save, then archive the world to cold storage and **destroy** the compute (near-zero idle cost). Reversible. |
| **wake** | Operator action: recreate the compute, restore the world from the archive, and power on. The inverse of `hibernate`. |
| **destroy** | Delete the compute + its disk outright (no archive). Dev cost-safety teardown / nuke. |

## Architecture

| Term | Meaning |
|---------|-------------|
| **port** | Domain interface (`ComputePort`, `GameServerPort`, `CommunicationPort`, `ArchivePort`). |
| **adapter** | Concrete implementation of a port (DockerCompute, PalworldServer, LocalArchive…). |
| **ArchivePort** | Blob store for the world save, decoupled from compute (cold tier). Impls: LocalArchive, GcsArchive (ADR 0006). |
| **hot / cold tier** | Hot = live save on the running compute's disk; cold = save archived in cheap durable storage with the compute destroyed. |
| **composition root** | The `app` that wires real adapters to the domain. |
| **functional core / imperative shell** | Pure domain; I/O and time at the boundary. |
| **reduce** | Pure function `(state, event, cfg) → {state, commands}`. |
| **command** | Effect that the domain requests and the shell executes by calling ports. |
| **contract test** | Battery that any implementation of a port must pass (fake and real). |

## Infra / game

| Term | Meaning |
|---------|-------------|
| **dedicated server** | Headless game process that holds the world and listens on a port. |
| **SteamCMD** | Steam CLI to download dedicated-server binaries (Palworld appid 2394010). |
| **RCON** | Remote admin protocol (TCP). Palworld: `ShowPlayers`, `Save`, `Shutdown`, `Broadcast`. |
| **REST API (Palworld)** | Admin HTTP API (TCP 8212, Basic auth with `ADMIN_PASSWORD`). |
| **watchdog** | Mechanism that checks activity periodically and triggers the auto-rest. |
