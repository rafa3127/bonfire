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

> Coverage gate wired: `@vitest/coverage-v8` with a **100%** threshold (statements/branches/
> functions/lines) on `core` and the mockable adapter code (`pnpm test:coverage`, config in
> `vitest.config.ts`). Non-mockable real I/O (Docker/REST/stdin) is excluded and verified by
> integration; the only unreachable defensive code (`assertNever` + the `??` I/O defaults) is
> wrapped in `/* v8 ignore */`. Composition (`apps/*`) is not gated.

### 2. `test-support`
- [x] `FakeCompute`, `FakeGameServer`, `FakeComms`
- [x] **Contract tests** per port (`computeContract`/`gameContract`/`commsContract` — run against the
      fakes as unit; reusable by adapters in `*.integration.test.ts`)

### 3. Adapters
- [x] `comms-console` (`ConsoleComms`) + unit **100%** (injectable `log`/`lines` collaborators;
      pino+stdin defaults marked `/* v8 ignore */`; passes `commsContract` as a unit test)
- [x] `compute-docker` (`DockerCompute` with dockerode): provision/start/stop/inspect→state.
      State-mapping logic **unit 100%**; real Docker I/O verified by integration (`computeContract` vs a live container)
- [x] `game-palworld` (`PalworldServer`): Palworld REST API (`status`/`getActivePlayers`/`saveAndShutdown`).
      Parsing **unit 100%** + injectable HTTP client; live REST verified by an env-gated integration test (RCON noted as an alternative transport, not used)

### 4. `apps/palworld-local`
- [x] Env parsing with zod (loaded via Node's native `--env-file`), instantiate real adapters, wiring
- [x] commander CLI: `kindle` and `watch` subcommands; `rest`/`status`/`who` are consumed as console
      input within a running session (standalone one-shot subcommands would need IPC/state persistence — out of slice)
- [x] `watch` loop (`WatchEngine` + `runWatch`): poll `status`/`getActivePlayers` →
      `PlayersObserved`/`Tick` → `reduce` → `executeCommands`; the clock is injected (deterministic, unit-tested)
- [x] Coverage: `config`, `run-watch`, `WatchEngine` unit-tested; `main.ts` is thin composition glue

### 5. Palworld container
- [x] `infra/palworld/docker-compose.yml` (reference) + the app provisions the same shape via dockerode:
      image `thijsvanloef/palworld-server-docker`, `platform: linux/amd64`
      - Ports: `8211/udp`, `25575/tcp` (RCON), `8212/tcp` (REST)
      - Env: `RCON_ENABLED`, `RCON_PORT`, `REST_API_ENABLED`, `REST_API_PORT`, `ADMIN_PASSWORD`,
        `SERVER_NAME`, `PLAYERS`, `COMMUNITY=false`
      - Saves in a **named Docker volume** at `/palworld` (not a bind-mount)
      - `ADMIN_PASSWORD` is read from a gitignored `.env` (Compose interpolation), never hardcoded
- [x] ⚠️ Confirmed env var names + REST endpoints against the official docs — `PalworldServer` matches the live API

## End-to-end verification

**Unit (no Docker):** `reduce`, `evaluateActivity`, use-cases with fakes → prove auto-rest
without a container.

**Integration (with Docker) — ✅ verified 2026-06-14:**
1. `pnpm install && pnpm build` (green)
2. `node --env-file=apps/palworld-local/.env apps/palworld-local/dist/main.js kindle palworld`
   → provisions + powers the container; connect the Palworld client to `localhost:8211`
3. With a short `EMBER_GRACE_MS` (e.g. 3 min): connect, play, disconnect → observed
   `LIT → EMBERS → DOUSING → DARK` and the container stopping by itself (auto-rest)
4. Reignite: reconnect within the grace window → `EMBERS → LIT` without shutting down
5. Adapter contract against a live server: `BONFIRE_ADMIN_PASSWORD=… pnpm test:integration`

## Risks (in order)

1. **UDP 8211 through WSL2** — test client connectivity from day 1
   (`networkingMode=mirrored`). The control plane (TCP RCON/REST) is not affected.
2. **OOM** if `.wslconfig memory` < what Palworld requests.
3. **Corrupt save** if the save→shutdown→powerOff order is skipped.
4. Map `State.Health` (`starting`/`healthy`/`unhealthy`); `KINDLING` with a generous timeout
   (the first start downloads via SteamCMD, minutes).

## Exit criterion (DoD)

- Unit tests green with the Milestone's coverage targets (100% in `core` and mockable code).
  → 105 unit + contract tests green, and `pnpm test:coverage` **enforces** 100%
    (statements/branches/functions/lines) on `core` + the mockable adapters. ✅ met.
- Integration: the full `kindle → play → idle → auto-rest` cycle observed against real Palworld
  in local Docker, with the save intact. → **✅ met (verified manually on 2026-06-14).**
