# Milestone 1 — Local vertical slice

**Goal:** `bonfire kindle palworld` brings up the container; `watch` queries players and
shuts off by itself when there is no one for N minutes — all local, no cloud or Discord.

## Implementation order (SDD: spec → test → code)

### 1. `core` (domain)
- [x] Types: `SessionState`, `SessionEvent`, `SessionCommand`, `SessionConfig`,
      `DomainNotification`, `IdleDecision` (per `docs/03-domain-spec.md`) — in `src/domain/`
- [x] `evaluateActivity` (pure) + tests for the 5-row table → **100%**
- [x] `reduce` (pure, total) + tests for the transition table (incl. totality & purity invariants) → **100%**
- [x] Interfaces for the 3 ports — `ComputePort`/`GameServerPort`/`CommunicationPort` (+ supporting
      types `ComputeSpec`/`ComputeHandle`/`PortMapping`/`VolumeMount`) in `src/ports/`
- [x] Use-cases that interpret commands (orchestration) + tests with fakes → **100%** —
      `executeCommands` (see ADR 0004), tested with inline doubles in `core`; the shared fakes live
      in `test-support`

> Coverage gate still to wire: `@vitest/coverage-v8` + a 100% threshold for `core`. The domain
> code is ready for it — the only unreachable defensive lines (`assertNever` + its `default`) are
> already marked with `/* v8 ignore */`.

### 2. `test-support`
- [x] `FakeCompute`, `FakeGameServer`, `FakeComms`
- [x] **Contract tests** per port (`computeContract`/`gameContract`/`commsContract` — run against the
      fakes as unit; reusable by adapters in `*.integration.test.ts`)

### 3. Adapters
- [x] `comms-console` (`ConsoleComms`) + unit **100%** (injectable `log`/`lines` collaborators;
      pino+stdin defaults marked `/* v8 ignore */`; passes `commsContract` as a unit test)
- [ ] `compute-docker` (`DockerCompute` with dockerode): provision/start/stop/inspect→state.
      State-mapping logic **unit 100%**; the real I/O with Docker → **integration**
- [ ] `game-palworld` (`PalworldServer`): `getActivePlayers` (REST/RCON), `saveAndShutdown`,
      `status`. Parsing/mapping **unit 100%**; real RCON/REST → **integration**

### 4. `apps/palworld-local`
- [ ] Env parsing with zod (`--env-file`), instantiate real adapters, wiring of use-cases
- [ ] commander CLI: `kindle`, `rest`, `status`, `who`, `watch`
- [ ] `watch` loop: poll `getActivePlayers` → `PlayersObserved`/`Tick` → `reduce` → execute commands
- [ ] Coverage: as much as reasonable (env parsing, wiring, loop)

### 5. Palworld container
- [ ] `infra/palworld/docker-compose.yml` and/or spec for dockerode:
      image `thijsvanloef/palworld-server-docker`, `platform: linux/amd64`
      - Ports: `8211/udp`, `25575/tcp` (RCON), `8212/tcp` (REST)
      - Env: `RCON_ENABLED`, `RCON_PORT`, `REST_API_ENABLED`, `REST_API_PORT`, `ADMIN_PASSWORD`,
        `SERVER_NAME`, `PLAYERS`, `COMMUNITY=false`
      - Saves in a **named Docker volume** at `/palworld` (not a bind-mount)
- [ ] ⚠️ Confirm the exact env var names and REST endpoints against the image's current docs

## End-to-end verification

**Unit (no Docker):** `reduce`, `evaluateActivity`, use-cases with fakes → prove auto-rest
without a container.

**Integration (with Docker):**
1. `pnpm install && pnpm -r build` (green)
2. `pnpm --filter palworld-local dev kindle palworld` → container `LIT`; connect the Palworld
   client to `localhost:8211`
3. `... status` / `... who` → players via RCON/REST
4. `... watch` with a short `emberGrace` (e.g. 2 min) and no one connected → observe
   `LIT→EMBERS→DOUSING→DARK` and the container stopped by itself; verify the save is intact
5. Manual `... rest` → clean `SaveAndShutdown` + `PowerOff`

## Risks (in order)

1. **UDP 8211 through WSL2** — test client connectivity from day 1
   (`networkingMode=mirrored`). The control plane (TCP RCON/REST) is not affected.
2. **OOM** if `.wslconfig memory` < what Palworld requests.
3. **Corrupt save** if the save→shutdown→powerOff order is skipped.
4. Map `State.Health` (`starting`/`healthy`/`unhealthy`); `KINDLING` with a generous timeout
   (the first start downloads via SteamCMD, minutes).

## Exit criterion (DoD)

- Unit tests green with the Milestone's coverage targets (100% in `core` and mockable code).
- Integration: the full `kindle → play → idle → auto-rest` cycle observed against real Palworld
  in local Docker, with the save intact.
