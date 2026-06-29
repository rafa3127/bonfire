import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Golden rule #1: `core` imports nothing external (no adapter deps, no node:* with I/O,
// no timers). The override below enforces it mechanically.
const CORE_FORBIDDEN_MODULES = [
  // node:* with I/O or effects — the domain is pure
  'node:fs',
  'node:fs/promises',
  'node:net',
  'node:http',
  'node:https',
  'node:dgram',
  'node:dns',
  'node:tls',
  'node:child_process',
  'node:os',
  'node:process',
  'node:timers',
  'node:timers/promises',
  // adapter/app deps — the domain does not know them
  'dockerode',
  'rcon-client',
  'pino',
  'commander',
  'zod',
];

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/node_modules/**', '**/*.tsbuildinfo', 'coverage/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // A leading underscore marks an argument/variable as deliberately unused — needed when a method
    // must satisfy a port signature positionally but ignores some parameters (e.g. SelfCompute's
    // no-op provision/powerOn). The convention is opt-in: only `_`-prefixed names are exempt.
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Pure domain isolation.
    files: ['packages/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: CORE_FORBIDDEN_MODULES.map((name) => ({
            name,
            message: 'core is pure domain: no I/O, no adapter deps. Effects leave as commands.',
          })),
          patterns: [
            {
              group: ['@bonfire/*'],
              message: 'core is the base layer: it does not import adapters or other workspace packages.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'setTimeout', message: 'core is pure: time enters as data (Date, elapsedIdleMs), not as a timer.' },
        { name: 'setInterval', message: 'core is pure: the clock lives in the imperative shell (apps/*).' },
        { name: 'setImmediate', message: 'core is pure: no timers.' },
      ],
    },
  },
);
