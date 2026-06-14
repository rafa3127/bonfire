import { describe, it, expect } from 'vitest';
import { CORE_PACKAGE } from './index.js';

// Smoke test: proves that the Vitest harness runs. It will be replaced by the domain tests
// (reduce / evaluateActivity / use-cases) derived from docs/03-domain-spec.md in Milestone 1.
describe('@bonfire/core skeleton', () => {
  it('exposes its package marker', () => {
    expect(CORE_PACKAGE).toBe('@bonfire/core');
  });
});
