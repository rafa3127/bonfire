# 01 — Architecture

Hexagonal architecture (ports & adapters) with **functional core, imperative shell**.

## Layers and dependency

```
apps/*        thin composition roots (wiring + CLI + time loop)
   │ depends on
   ▼
adapters/*    one package per adapter (heavy deps isolated)
   │ depends on
   ▼
core          domain + ports · ZERO external deps · NO timers
```

**Rule:** the dependency is unidirectional `apps → adapters → core`. Never the other way around. A lint
rule (`no-restricted-imports`) forbids imports of adapters/`node:*` with I/O inside `core`.

## Packages

| Package | Responsibility | Deps |
|---------|-----------------|------|
| `packages/core` | Ports + domain: `reduce`, `evaluateActivity`, `executeCommands` (command interpreter) + `RuntimeContext`, `hibernate`/`wake`/`coldStore` use-cases | none |
| `packages/runtime` | Port-agnostic watch loop shared by the local CLI and the in-VM agent: `WatchEngine` + `runWatch` | core |
| `packages/heartbeat` | Shared player-status heartbeat port (`HeartbeatReader`/`HeartbeatPublisher`) — ADR 0012 D5.1 / 0013 D5 | core |
| `packages/watchdog` | Idle/leak sweep: pure `classify` policy + `runSweep` orchestration over injected ports — ADR 0013 | core, heartbeat |
| `packages/adapters/compute-docker` | `DockerCompute implements ComputePort` (dockerode) | core, dockerode |
| `packages/adapters/compute-gce` | `GceCompute implements ComputePort` (GCP SDK) + `SelfCompute` (in-VM self-stop) + `GceInstanceLister` (the watchdog's server enumeration) — Milestones 3+ | core, watchdog (its lister port), GCP SDK |
| `packages/adapters/game-palworld` | `PalworldServer implements GameServerPort` (REST; rcon-client as alternative transport) | core, rcon-client |
| `packages/adapters/game-astroneer` | `AstroneerServer implements GameServerPort` (the game's single-client TCP console, connect-per-command) — Milestone 6, ADR 0017 | core |
| `packages/adapters/comms-console` | `ConsoleComms implements CommunicationPort` (stdin/stdout) | core |
| `packages/adapters/comms-discord` | Discord communicator (ADR 0012 D-form): `DiscordNotifier` (channel webhook) + `parse`/`CommandHandler` (slash command → use-case) + the two command tiers | core, heartbeat |
| `packages/adapters/archive-local` | `LocalArchive implements ArchivePort` (filesystem) — Milestone 2.5 | core |
| `packages/adapters/archive-gcs` | `GcsArchive implements ArchivePort` (GCS bucket) — Milestone 3 | core, GCP SDK |
| `packages/adapters/heartbeat-gcs` | `GcsHeartbeat implements HeartbeatReader+Publisher` (GCS object; freshness = object update time) | heartbeat, GCP SDK |
| `packages/test-support` | Reusable fakes + contract tests | core, heartbeat (+ vitest) |
| `apps/palworld-local` | Composition root + CLI + `watch` loop (local slice) | everything |
| `apps/astroneer-local` | Milestone 6's proof: `palworld-local`'s structural sibling wiring `AstroneerServer` — only the spec and the game wiring differ | everything |
| `apps/palworld-gce` | Composition root + CLI against GCE/GCS (cloud slice) | everything |
| `apps/palworld-gce-agent` | In-VM idle-watch agent: auto-`rest` + heartbeat publishing (ADR 0010/0011) | everything |
| `apps/astroneer-gce-agent` | Astroneer flavor of the in-VM idle-watch agent (ADR 0019 D3): same agent shape wiring `AstroneerServer` against `localhost` | everything |
| `apps/palworld-discord-local` | Discord front door over the local slice: discord.js gateway hosting the `CommandHandler` + readiness announcements (ADR 0012, local proof) | everything |
| `apps/bonfire-watchdog` | External sweep plane (Cloud Run, ADR 0013): HTTP host that runs `runSweep` over `GceInstanceLister` + `GceCompute` + `GcsArchive` + `GcsHeartbeat` | everything |
| `apps/palworld-discord-gce` | Discord front door's cloud host (Cloud Run, ADR 0014): Ed25519-verified interactions webhook driving the GCE slice; cold hibernate | everything |

## The 3 ports (signatures)

> The semantics of states/events/commands is in `docs/03-domain-spec.md`.

```ts
// ---------- ComputePort ----------
export interface ComputePort {
  provision(spec: ComputeSpec): Promise<ComputeHandle>;      // idempotent: adopts an existing named resource (ADR 0020)
  powerOn(h: ComputeHandle): Promise<void>;
  powerOff(h: ComputeHandle, opts?: { forced?: boolean }): Promise<void>;  // forced => kill, else graceful
  getState(h: ComputeHandle): Promise<ComputeState>;
  destroy(h: ComputeHandle): Promise<void>;                 // delete the resource + its disk (zero idle cost)
  exportState(h: ComputeHandle): Promise<StateBlob>;        // read the save out as a portable blob
  importState(h: ComputeHandle, data: StateBlob): Promise<void>; // restore a blob onto the disk (pre powerOn)
}

// Node-free so `core` stays dependency-free; adapters concretise it (streams/Buffers/files).
export type StateBlob = AsyncIterable<Uint8Array>;

export type ComputeState =
  | { tag: 'Absent' }
  | { tag: 'Stopped' }
  | { tag: 'Starting' }
  // `address` (e.g. 'host:port'): where the running workload is reachable. Optional, Running-only,
  // observable source of truth for the server address — the address can change on every power-on
  // (a stopped cloud VM gets a new ephemeral IP), so it is state, not a return value. ADR 0008.
  | { tag: 'Running'; health: 'starting' | 'healthy' | 'unhealthy'; address?: string }
  | { tag: 'Failed'; reason: string };

// ---------- GameServerPort ----------
export interface GameServerPort {
  status(): Promise<GameStatus>;
  getActivePlayers(): Promise<PlayerInfo[]>;
  saveAndShutdown(o: { graceSeconds: number; message?: string }): Promise<void>;
}

export interface PlayerInfo { name: string; playerId?: string; steamId?: string; }
export type GameStatus =
  | { tag: 'Unreachable' }
  | { tag: 'Online'; players: number; version?: string };

// ---------- CommunicationPort ----------
// `receiveCommands` (streaming) is the in-session/console model — a live WatchEngine drains it.
// A cloud communicator (Discord over a scale-to-zero webhook) is request/response and has no live
// engine when the server is DARK, so it does NOT implement this streaming inbound. It is instead an
// outbound notifier (`notify` over a channel webhook) plus a request/response handler that maps a
// command straight to a use-case. `core` is unchanged either way. See ADR 0012.
export interface CommunicationPort {
  receiveCommands(): AsyncIterable<InboundCommand>;     // kindle/rest/status/who/watch
  notify(e: DomainNotification): Promise<void>;
}

export type InboundCommand =
  | { tag: 'Kindle' } | { tag: 'Rest' }
  | { tag: 'Status' } | { tag: 'Who' } | { tag: 'Watch' };

export type DomainNotification =
  | { tag: 'StateChanged'; from: string; to: string }
  | { tag: 'PlayersUpdate'; count: number }
  | { tag: 'GoingDark'; reason: 'idle' | 'operator' }
  | { tag: 'Error'; message: string };

// ---------- ArchivePort (decoupled state durability — ADR 0006) ----------
// A pure blob store, independent of compute. Cold tier: the save lives here (cheap, durable) while
// the VM/container is fully deleted -> near-zero idle cost, and the save becomes portable (migration).
export interface ArchivePort {
  save(id: string, data: StateBlob): Promise<ArchiveHandle>;
  load(id: string): Promise<StateBlob>;
  exists(id: string): Promise<boolean>;
  remove(id: string): Promise<void>;
}
```

The `hibernate` / `wake` use-cases live in `core` and orchestrate the three ports in a consistent
order (archiving only ever against a stopped server):

```
hibernate: game.saveAndShutdown → (confirm stopped) → compute.exportState → archive.save → compute.destroy
wake:      archive.load → compute.provision → compute.importState → compute.powerOn
```

The state machine is untouched: `DARK` stays the user-facing "off"; archival is infra below it. A
normal `kindle` after hibernation restores because `Provision`, when interpreted, queries
`compute.getState` + `archive.exists` and restores if an archive is present. See ADR 0006.

The archive is a **backend-agnostic tarball with a canonical layout** (the world's contents at the tar
root, no wrapper directory), so a `StateBlob` produced by one compute adapter restores on another — the
portability that the cloud onboarding path (a `DockerCompute`-made archive woken by `GceCompute`) relies
on. `GceCompute.importState` un-nests a lone wrapper directory to keep that promise honest
(ADR [0021](decisions/0021-cross-adapter-archive-layout.md)). `provision` is idempotent/adoptive: the
domain re-emits `Provision` on every `Kindle` from `DARK`, so provisioning an already-existing resource
adopts it rather than failing (ADR [0020](decisions/0020-idempotent-adoptive-provision.md)).

## Why one package per adapter (not a single module)

Each adapter drags in heavy and sometimes incompatible deps (Docker SDK, RCON, in the future the GCP
SDK, discord.js). A single module would force every composition to install them all. With one
package per adapter, each `app` pulls in **only** what it uses. That is the whole point of the hexagonal approach.

## Dependency rules and boundaries

- `core` is ESM-only, with no deps. It exports ports + domain + types.
- Adapters depend on `core` with `"@bonfire/core": "workspace:*"`.
- Config validation (zod) **only at the boundary** (adapters/apps); `core` receives already-validated types.
- `ADMIN_PASSWORD` is the single source of truth: it feeds the container's env (compute) and the
  RCON/REST creds (game). It is validated once in the composition root.

## Command execution (domain use-case)

`reduce` only *returns* `SessionCommand[]`; a `core` use-case `executeCommands(commands, ports, ctx)`
interprets them by calling the ports, in order, and returns an updated `RuntimeContext`
(`{ spec, handle? }`). The shell persists that context next to `SessionState`. See ADR 0004 and
`docs/03-domain-spec.md` for the full contract.

## The watch loop (imperative shell)

`packages/runtime` is the seam an `apps/*` composition root constructs to drive the pure domain — the
single most important integration point. It has no timers of its own; the clock is injected.

```ts
// WatchEngine — holds the current SessionState + RuntimeContext; turns observations into events,
// runs them through reduce, executes the resulting commands via executeCommands.
class WatchEngine {
  constructor(ports: ExecutorPorts, cfg: SessionConfig, spec: ComputeSpec);
  get currentState(): SessionState;
  dispatch(event: SessionEvent): Promise<void>;   // process an event + the feedback it triggers
  poll(now: Date): Promise<void>;                  // one cycle: observe the world → build events → dispatch
}

// runWatch — the timer loop. Injectable clock/sleep/stop-condition; the default uses the real clock.
function runWatch(target: { poll(now: Date): Promise<void> }, opts: { pollIntervalMs: number }): Promise<void>;
```

The wiring in every shell is the same three moves: `const engine = new WatchEngine(ports, session, spec)`;
map inbound channel intents to `engine.dispatch({ tag: 'Kindle' | 'Rest', at: new Date() })`; and hand the
engine to `runWatch(engine, { pollIntervalMs })`, which calls `engine.poll(new Date())` on each tick.
`poll` observes the game (players → `PlayersObserved`, unreachable → `Unreachable`) and always emits a
`Tick` that drives the kindle/ember/dousing deadlines. **Resilience (ADR 0005):** `poll` catches every
port exception, surfaces it via comms, and retries next tick — the loop never dies, and state still
progresses because it is committed before effects run. To wire this into an app step by step, see the
[composition-root guide](guides/composition-root.md).

## Clean shutdown (part of the state machine + the executor)

It crosses 2 ports, which is why it lives in `core`, not in an adapter:

```
getActivePlayers (zero) → SaveAndShutdown(grace) [GameServerPort]
  → (wait/confirm) → PowerOff [ComputePort]
  → if the graceful path exceeds the timeout ⇒ forced PowerOff
```

The ordering and the timeout-to-forced-`PowerOff` are encoded in the `Dousing` state of `reduce`
(`dousingTimeoutMs`); `executeCommands` performs the resulting port calls in the emitted order.

## Decisions

Non-trivial architecture decisions are recorded as ADRs under `docs/decisions/`. The foundational
ones, reflected throughout this document, are:

- [ADR 0001 — Naming and domain language](decisions/0001-naming-and-domain-language.md)
- [ADR 0002 — Hexagonal architecture](decisions/0002-hexagonal-architecture.md)
- [ADR 0003 — Tech stack](decisions/0003-tech-stack.md)
- [ADR 0004 — Command execution in a core use-case](decisions/0004-command-execution-in-core.md)
- [ADR 0005 — Failure handling: unreachable grace + shell resilience](decisions/0005-failure-handling.md)
- [ADR 0006 — Decoupled state persistence: ArchivePort + hibernate/wake](decisions/0006-decoupled-persistence-archive-port.md)
