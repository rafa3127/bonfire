# Guide — Writing a new adapter

> **Who this is for:** you have a **port** (a `core` interface) and you want a new **implementation**
> of it — a new game, a new compute backend, a new archive store, a new comms channel. This is the
> mechanical, port-agnostic "how". For the *why* of the hexagon read
> [`../01-architecture.md`](../01-architecture.md); for a fully-worked game example read ADR
> [`0017`](../decisions/0017-second-game-astroneer.md).

An adapter is the **only** place a concrete technology (dockerode, `@google-cloud/*`, a REST/RCON/TCP
client) is allowed to appear. The golden rule: an adapter **implements one port** and depends only on
`@bonfire/core` **types** plus its own I/O library — never on another adapter, never on an app. The
domain never imports it; a composition root (`apps/*`) wires it in.

## Step 0 — Pick the port

Every port lives in `packages/core/src/ports/` and its signatures are documented (source of truth) in
[`../01-architecture.md`](../01-architecture.md#the-3-ports-signatures). Each port already has ≥ 2 implementations —
read the closest one as a template.

| Port | Responsibility | Existing adapters (templates) |
|------|----------------|-------------------------------|
| `GameServerPort` | status / players / save-and-shutdown of one game | `game-palworld` (REST+RCON), `game-astroneer` (TCP console) |
| `ComputePort` | provision / power / persist the infra that runs the game | `compute-docker`, `compute-gce` |
| `ArchivePort` | a blob store for the world tarball | `archive-local`, `archive-gcs` |
| `CommunicationPort` (+ notifier/handler) | turn a channel into inbound intents / outbound notices | `comms-console`, `comms-discord` |
| `HeartbeatPort` | publish/read the player-status signal | `heartbeat-gcs` + `FakeHeartbeat` |

If you are adding a whole **new port** (not just a new implementation of an existing one), see
[Step 5](#step-5--a-brand-new-port-not-just-a-new-adapter).

## Step 1 — Create the package skeleton

Copy an existing adapter's shape (e.g. `packages/adapters/game-astroneer`). It is intentionally tiny:

- **`package.json`** — ESM, private, workspace dep on core:
  ```jsonc
  {
    "name": "@bonfire/game-<x>",
    "type": "module",
    "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } },
    "main": "./dist/index.js",
    "types": "./dist/index.d.ts",
    "scripts": { "build": "tsc -b", "clean": "tsc -b --clean" },
    "dependencies": { "@bonfire/core": "workspace:*", "zod": "^3.23.0" },
    "devDependencies": { "@bonfire/test-support": "workspace:*" }
  }
  ```
- **`tsconfig.json`** — a TS project-reference stub that references `../../core` (copy a sibling's).
- **`src/index.ts`** — the public surface: re-export the class and its option types only.
- **ESM discipline (golden rule 4):** `"type": "module"`, NodeNext, **relative imports carry the `.js`
  extension** (`import { parse } from './parse.js'`) even though the source is `.ts`.

Then add the package to the workspace build (it is picked up by `pnpm -r build` automatically; if you
use TS project references from an app, add it to that app's `tsconfig` `references`).

## Step 2 — Implement the port: pure core + injectable I/O

This is the pattern **every** adapter follows, and it is what makes the coverage gate reachable:

1. **Put the pure logic in its own module** (`parse.ts`, `mapping.ts`, `startup-script.ts`…) — string
   parsing, shape mapping, script building. Validate external input with **zod at the boundary**. Pure
   functions are trivially 100 %-unit-testable and belong in the coverage gate.
2. **Make the real I/O an injectable collaborator.** The adapter class takes its transport/client as a
   constructor argument with a real default, so a test can pass a fake:
   ```ts
   export class AstroneerServer implements GameServerPort {
     constructor(private readonly console: AstroneerConsole, /* … */) {}
   }
   ```
   `game-palworld` injects an HTTP `fetch`; `compute-docker` injects a `dockerode` client; `compute-gce`
   injects the Google clients. The **thin class** just wires calls to the pure module + the injected I/O.
3. **Mark the un-mockable real transport `/* v8 ignore */`.** The one function that opens the real
   socket / spawns the real process (e.g. `socketConsole`, `defaultHttp`) is excluded from coverage and
   proven by the integration test instead.

**Coverage rule** (`CLAUDE.md`): mockable code → **100 % unit**; non-mockable real I/O → **integration
only**. The pure/injectable split is how you land on the right side of that line.

## Step 3 — Meet the shared contract (the obligation that keeps the abstraction honest)

`packages/test-support` ships one **reusable contract per port** — `gameContract`, `computeContract`,
`archiveContract`, `commsContract`, `heartbeatContract`. Each is a battery of `it(...)` cases that any
implementation must pass. You call the **same** contract twice:

**a) A unit test** — against a fake / injected double, runs in the fast `pnpm test` loop:
```ts
// packages/adapters/game-astroneer/src/astroneer-server.test.ts
import { gameContract } from '@bonfire/test-support';
// … build an AstroneerServer over a fake in-memory console …
gameContract('AstroneerServer (fake console)', () => fakeConsole().server);
```

**b) An integration test** — against the **real** backend, env-gated, in a `*.integration.test.ts`
file (the filename is what routes it to Vitest's `integration` project so it never blocks the unit loop):
```ts
// packages/adapters/game-astroneer/src/astroneer-server.integration.test.ts
import { gameContract } from '@bonfire/test-support';
const consolePort = process.env['BONFIRE_ASTRONEER_CONSOLE_PORT'];
if (consolePort !== undefined && consolePort !== '') {
  gameContract('AstroneerServer (live console)', () => new AstroneerServer(/* real socket console */));
}
```

Skipping the contract is how an abstraction silently rots — don't. If your adapter has behavior the
contract doesn't yet assert but should (true of every adapter at some point), **grow the contract** in
`test-support` so every implementation is held to it, rather than writing a one-off test.

## Step 4 — Verify

```bash
pnpm -r build
pnpm test              # unit incl. your contract-against-fake
pnpm test:coverage     # the 100% gate must stay green (your pure modules are measured)
pnpm test:integration  # runs your *.integration.test.ts when its env vars are set + the backend is up
```

## Step 5 — A brand-new port (not just a new adapter)

If no port fits, you are extending the hexagon's edge, which is a **`core` change** — do it spec-first
(SDD): add the interface under `packages/core/src/ports/`, document its signatures in
[`../01-architecture.md`](../01-architecture.md), and in `packages/test-support` add **both** a `Fake…`
implementation **and** a new `…Contract`. Only then write the real adapter (Step 1–4). If the port is
consumed by the domain via a command, that ripples into `executeCommands` — see the
[domain-change checklist](../03-domain-spec.md#changing-the-domain-sdd-checklist).

## Checklist

- [ ] Package created from a sibling's skeleton (`@bonfire/core` workspace dep, ESM, `.js` imports).
- [ ] Pure logic in its own module(s), zod at the boundary.
- [ ] Real I/O injectable; the un-mockable transport marked `/* v8 ignore */`.
- [ ] `src/index.ts` re-exports the class + option types.
- [ ] `<name>.test.ts` calls the port contract against a fake (unit, in the gate).
- [ ] `<name>.integration.test.ts` calls the **same** contract against the real backend, env-gated.
- [ ] `pnpm -r build`, `pnpm test:coverage` (100 %) and `pnpm lint` are green.
- [ ] The adapter is referenced by **no** other adapter and by **no** domain code — only wired in an app.

Next: [wire it into an application →](composition-root.md).
