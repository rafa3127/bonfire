import { defineConfig } from 'vitest/config';

// Two projects (replaces the deprecated vitest.workspace.ts):
//  - `unit`: fast, without Docker. Runs by default (`pnpm test`).
//  - `integration`: requires real Docker/RCON. Files `*.integration.test.ts`.
//    Runs separately (`pnpm test:integration`), does not block the unit loop.
export default defineConfig({
  test: {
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
          include: ['packages/**/*.integration.test.ts', 'apps/**/*.integration.test.ts'],
          exclude: ['**/node_modules/**', '**/dist/**'],
        },
      },
    ],
  },
});
