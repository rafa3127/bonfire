import { defineConfig } from 'vitest/config';

// Two projects (replaces the deprecated vitest.workspace.ts):
//  - `unit`: fast, without Docker. Runs by default (`pnpm test`).
//  - `integration`: requires real Docker/RCON. Files `*.integration.test.ts`.
//    Runs separately (`pnpm test:integration`), does not block the unit loop.
export default defineConfig({
  test: {
    // Coverage gate. Enforces the Milestone's testing target: 100% on `core` and on the
    // mockable adapter code (a substitutable collaborator makes them unit-testable). It runs
    // with the default `pnpm test` (unit project). Non-mockable real I/O (Docker/REST) is
    // excluded here and verified by integration tests instead; composition (`apps/*`) is not gated.
    coverage: {
      provider: 'v8',
      all: true, // measure listed files even if no test imports them (an untested file must fail, not vanish)
      include: [
        'packages/core/src/**/*.ts',
        'packages/runtime/src/**/*.ts', // port-agnostic watch runtime (WatchEngine + runWatch); clock injected -> unit-testable
        'packages/watchdog/src/policy.ts', // pure sweep policy (ADR 0013 D4)
        'packages/watchdog/src/sweep.ts', // sweep orchestration; ports injected -> unit-testable
        'packages/adapters/comms-console/src/**/*.ts',
        'packages/adapters/comms-discord/src/format.ts', // pure notification formatter
        'packages/adapters/comms-discord/src/discord-notifier.ts', // injectable HTTP -> unit-testable
        'packages/adapters/comms-discord/src/parse.ts', // pure interaction -> intent parser
        'packages/adapters/comms-discord/src/command-handler.ts', // request/response handler; ports injected -> unit-testable
        'packages/adapters/comms-discord/src/operations.ts', // pure in-flight saga gate (ADR 0016 D1)
        'packages/adapters/comms-discord/src/commands.ts', // slash command definitions (data)
        'packages/adapters/comms-discord/src/help.ts', // pure per-tier help texts
        'packages/adapters/comms-discord/src/verify.ts', // Ed25519 request verification (deterministic node:crypto, ADR 0014)
        'packages/adapters/comms-discord/src/announce-ready.ts', // D6 readiness watcher; sleep injected -> unit-testable
        'packages/adapters/comms-discord/src/announce-on-lit.ts', // pure comms decorator; post + address injected -> unit-testable (ADR 0018 D1)
        'packages/adapters/comms-discord/src/registration.ts', // pure command -> registration payload mapping
        'packages/adapters/compute-docker/src/mapping.ts', // pure shape logic; docker-compute.ts is I/O (integration)
        'packages/adapters/compute-gce/src/mapping.ts', // pure status mapping; gce-compute.ts is I/O (integration)
        'packages/adapters/compute-gce/src/list-mapping.ts', // pure instance -> ServerInstance sifting; gce-instance-lister.ts is I/O
        'packages/adapters/compute-gce/src/startup-script.ts', // pure startup-script builder; gce-compute.ts is I/O
        'packages/adapters/compute-gce/src/reader-worker.ts', // pure reader-worker startup-script builder (ADR 0009)
        'packages/adapters/compute-gce/src/self-identity.ts', // metadata self-identify; fetch injected -> unit-testable (ADR 0010)
        'packages/adapters/compute-gce/src/self-compute.ts', // in-VM self-stop port; delegate injected -> unit-testable (ADR 0010)
        'packages/adapters/compute-gce/src/tar-guard.ts', // pure export-stream validator (2026-07-09 incident)
        'packages/adapters/game-palworld/src/parse.ts',
        'packages/adapters/game-palworld/src/palworld-server.ts', // injectable HTTP -> unit-testable
        'packages/adapters/game-astroneer/src/parse.ts', // pure console-response parsing (ADR 0017)
        'packages/adapters/game-astroneer/src/astroneer-server.ts', // injectable console -> unit-testable
        'packages/adapters/archive-local/src/**/*.ts', // filesystem archive: real I/O but unit-testable (temp dir)
      ],
      exclude: [
        '**/*.test.ts',
        '**/index.ts', // barrel re-exports
        'packages/core/src/ports/**', // port interfaces (types only, no runtime)
        'packages/core/src/domain/session.ts', // discriminated-union types only
        'packages/core/src/domain/notifications.ts', // notification types only
      ],
      thresholds: { 100: true }, // lines/functions/branches/statements all at 100%
    },
    projects: [
      {
        test: {
          name: 'unit',
          include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'],
          exclude: ['**/node_modules/**', '**/dist/**', '**/*.integration.test.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          // Real provisioning is slow. A full GCE lifecycle per test — provision (~1min) + power
          // on/off + an afterEach that deletes the instance AND its data disk — comfortably exceeds a
          // minute, so give integration a 5-min ceiling. The 5s/10s defaults are for unit tests; fast
          // tests (Docker) just finish early and never approach this.
          testTimeout: 300_000,
          hookTimeout: 300_000,
          include: ['packages/**/*.integration.test.ts', 'apps/**/*.integration.test.ts'],
          exclude: ['**/node_modules/**', '**/dist/**'],
        },
      },
    ],
  },
});
