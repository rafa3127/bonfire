// Inactivity policy. PURE, no timers: time enters as `elapsedIdleMs` (computed by the caller as
// `at - emberSince`). Exposed separately from `reduce` purely for testability; `reduce` delegates
// the Embers grace threshold here so the policy lives in one place.
// Source of truth: docs/03-domain-spec.md (Inactivity policy table).

import type { SessionConfig, SessionState } from './session.js';

export type IdleDecision =
  | { tag: 'StayLit' }
  | { tag: 'GoToEmbers' }
  | { tag: 'StayEmbers'; remainingMs: number }
  | { tag: 'ReturnToLit' }
  | { tag: 'GoDark' };

export interface ActivityInput {
  state: SessionState;
  playerCount: number;
  elapsedIdleMs: number;
  cfg: Pick<SessionConfig, 'emberGraceMs'>;
}

export function evaluateActivity(input: ActivityInput): IdleDecision {
  const { state, playerCount, elapsedIdleMs, cfg } = input;
  switch (state.tag) {
    case 'Lit':
      return playerCount > 0 ? { tag: 'StayLit' } : { tag: 'GoToEmbers' };
    case 'Embers':
      if (playerCount > 0) return { tag: 'ReturnToLit' };
      return elapsedIdleMs >= cfg.emberGraceMs
        ? { tag: 'GoDark' }
        : { tag: 'StayEmbers', remainingMs: cfg.emberGraceMs - elapsedIdleMs };
    default:
      // The policy is only defined for Lit/Embers (where activity drives transitions).
      // Calling it elsewhere is a programming error — fail loud rather than guess a decision.
      throw new Error(`evaluateActivity is only defined for Lit/Embers, got '${state.tag}'`);
  }
}
