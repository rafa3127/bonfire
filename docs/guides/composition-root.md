# Guide — Wiring an adapter into an application (composition root)

> **Who this is for:** you have adapters (yours + existing ones) and you want a runnable app — the
> **imperative shell** that owns the clock and glues an adapter set to the domain. Prereq: the port
> implementations exist ([adapter-authoring guide](adapter-authoring.md)). Template to copy:
> [`apps/palworld-local`](../../apps/palworld-local); its proven sibling: `apps/astroneer-local`.

An `apps/*` package is a **thin composition root**: it parses config, constructs the real adapters,
owns the time loop, and delegates **every** decision to the domain. **No domain logic lives in an app** —
if you find yourself writing an `if (players === 0)` in `main.ts`, it belongs in `core` instead.

## The anatomy — a small, repeatable convention

A local composition root is ~3 files (`palworld-local` is the reference):

| File | Job |
|------|-----|
| `src/config.ts` | The **zod boundary**: raw `env` → validated, already-typed shapes (`ComputeSpec`, `SessionConfig`, connection details). |
| `src/game-wiring.ts` | A tiny **factory** (`createGameServer(connection)`) that builds the game adapter from config — the one seam you swap per game. |
| `src/main.ts` | The **shell**: build the `WatchEngine` from the adapters, own the clock (`runWatch`), stream inbound commands, expose a CLI. |

### 1 · `config.ts` — validate once, at the edge

zod runs **only here** (golden rule). Parse the env into an `EnvSchema`, then map it into the domain's
own types so nothing downstream re-validates:

```ts
const EnvSchema = z.object({
  ADMIN_PASSWORD: z.string().min(1),
  GAME_PORT: z.coerce.number().int().positive().default(8211),
  EMBER_GRACE_MS: z.coerce.number().int().positive().default(600_000),
  // …poll interval, timeouts, image, volume, ports…
});

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const e = EnvSchema.parse(env);
  const spec: ComputeSpec = { name: e.CONTAINER_NAME, image: e.IMAGE, env: { /* … */ }, ports: [ /* … */ ], volumes: [ /* … */ ] };
  const session: SessionConfig = { emberGraceMs: e.EMBER_GRACE_MS, kindleTimeoutMs: e.KINDLE_TIMEOUT_MS, /* … */ };
  return { spec, session, pollIntervalMs: e.POLL_INTERVAL_MS, game: { /* connection */ }, archiveDir: e.ARCHIVE_DIR };
}
```

Notes worth copying: **a single source of truth for secrets** — `ADMIN_PASSWORD` feeds both the
container `env` and the RCON/REST credentials, parsed once. Ship a committed `.env.example` documenting
every variable; the real `.env` is gitignored.

### 2 · `game-wiring.ts` — the swap seam

Keep the game-adapter construction in a one-function factory so `main.ts` doesn't grow adapter-specific
detail, and a sibling app for another game changes only this file + the spec:

```ts
export function createGameServer(conn: GameConnection): GameServerPort {
  return new PalworldServer({ baseUrl: `http://${conn.host}:${conn.restPort}`, adminPassword: conn.adminPassword });
}
```

### 3 · `main.ts` — build the engine, own the clock

The **`WatchEngine`** (from `@bonfire/runtime`) is the integration seam between the adapters and the pure
domain. You hand it the ports, the `SessionConfig`, and the `ComputeSpec`; it holds the `SessionState`,
turns each poll into events, runs them through `reduce`, and executes the resulting commands via
`executeCommands`. See the signatures in [`../01-architecture.md`](../01-architecture.md#the-watch-loop-imperative-shell).

```ts
function buildSession() {
  const config = loadConfig(process.env);
  const comms = new ConsoleComms();
  const engine = new WatchEngine(
    { compute: new DockerCompute(), game: createGameServer(config.game), comms },
    config.session,
    config.spec,
  );
  return { engine, comms, pollIntervalMs: config.pollIntervalMs };
}

// kindle: provision + power on, then watch until idle-rest. runWatch owns the timer; WatchEngine owns the decisions.
program.command('kindle').argument('<game>').action(async () => {
  const { engine, comms, pollIntervalMs } = buildSession();
  await engine.dispatch({ tag: 'Kindle', at: new Date() });
  void consumeInbound(engine, comms);                 // operator commands typed into the session
  await runWatch(engine, { pollIntervalMs });          // the real clock loop → engine.poll(now)
});
```

- **`runWatch(engine, { pollIntervalMs })`** is the only place a real timer exists. It calls
  `engine.poll(new Date())` every interval; everything the domain does flows from that injected `Date`.
- **`consumeInbound`** drains `comms.receiveCommands()` and maps each inbound intent to
  `engine.dispatch({ tag: 'Kindle' | 'Rest', at: new Date() })`. This is how a channel (console here,
  Discord in the cloud) drives the session.

### One-shot operator ops (hibernate / wake / destroy)

These are **not** part of the watch loop — they are core **use-cases** composed directly:

```ts
await hibernate(ports, { spec, handle: { id: spec.name } }, { archiveId, graceSeconds });
await wake(ports, { spec }, { archiveId });
await ports.compute.destroy({ id: spec.name });
```

`hibernate`/`wake` (from `@bonfire/core`) orchestrate game + compute + archive in the correct order (ADR
[0006](../decisions/0006-decoupled-persistence-archive-port.md)); the app just supplies the ports.

## Cloud composition roots

The cloud apps (`palworld-gce`, `palworld-discord-gce`, the in-VM `*-gce-agent`s, `bonfire-watchdog`)
are the same idea with different adapters and a different driver: the front door is request-driven
(Cloud Run) rather than a local timer, and the in-VM agent runs the *same* `WatchEngine` against
`localhost`. The two-plane split is ADRs
[0008](../decisions/0008-cloud-runtime-topology-and-control-plane.md) /
[0010](../decisions/0010-control-plane-realization.md) /
[0012](../decisions/0012-communication-control-plane-topology.md); provisioning is Terraform per
deployment (ADR [0015](../decisions/0015-deployment-composition-roots.md)).

## Verify & run

```bash
cp apps/<app>/.env.example apps/<app>/.env      # set ADMIN_PASSWORD etc.
pnpm -r build
node --env-file=apps/<app>/.env apps/<app>/dist/main.js kindle <game>
```

## Checklist

- [ ] `config.ts` parses env with zod **once** and returns typed `ComputeSpec` / `SessionConfig`.
- [ ] `game-wiring.ts` (or the equivalent factory) is the only adapter-specific construction.
- [ ] `main.ts` builds `new WatchEngine(ports, session, spec)` and drives it with `runWatch`.
- [ ] Inbound commands map to `engine.dispatch(...)`; **no** decision logic in the app.
- [ ] `.env.example` documents every variable; the real `.env` is gitignored.
- [ ] A sibling app for a different game/infra changes only the wiring + spec, not the domain.
