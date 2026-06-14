import { describe, expect, it } from 'vitest';
import { evaluateActivity } from './activity.js';
import type { SessionState } from './session.js';

// Inactivity policy table — docs/03-domain-spec.md.
// | State  | playerCount | elapsedIdleMs   | Decision              |
// | Lit    | > 0         | —               | StayLit               |
// | Lit    | 0           | —               | GoToEmbers            |
// | Embers | > 0         | —               | ReturnToLit           |
// | Embers | 0           | < emberGraceMs  | StayEmbers{remaining} |
// | Embers | 0           | >= emberGraceMs | GoDark                |

const t0 = new Date('2026-06-14T12:00:00.000Z');
const cfg = { emberGraceMs: 300_000 } as const;
const lit: SessionState = { tag: 'Lit', players: 1, lastSeenActive: t0 };
const embers: SessionState = { tag: 'Embers', emberSince: t0, players: 0 };

describe('evaluateActivity', () => {
  it('Lit with players stays lit', () => {
    expect(evaluateActivity({ state: lit, playerCount: 2, elapsedIdleMs: 0, cfg })).toEqual({
      tag: 'StayLit',
    });
  });

  it('Lit with zero players goes to embers', () => {
    expect(evaluateActivity({ state: lit, playerCount: 0, elapsedIdleMs: 0, cfg })).toEqual({
      tag: 'GoToEmbers',
    });
  });

  it('Embers with players returns to lit (reignite)', () => {
    expect(evaluateActivity({ state: embers, playerCount: 1, elapsedIdleMs: 999_999, cfg })).toEqual({
      tag: 'ReturnToLit',
    });
  });

  it('Embers within grace stays, reporting remaining time', () => {
    expect(evaluateActivity({ state: embers, playerCount: 0, elapsedIdleMs: 120_000, cfg })).toEqual({
      tag: 'StayEmbers',
      remainingMs: 180_000,
    });
  });

  it('Embers exactly at grace goes dark (>= boundary)', () => {
    expect(evaluateActivity({ state: embers, playerCount: 0, elapsedIdleMs: 300_000, cfg })).toEqual({
      tag: 'GoDark',
    });
  });

  it('Embers past grace goes dark', () => {
    expect(evaluateActivity({ state: embers, playerCount: 0, elapsedIdleMs: 300_001, cfg })).toEqual({
      tag: 'GoDark',
    });
  });

  it('throws when called outside Lit/Embers (programming error)', () => {
    expect(() => evaluateActivity({ state: { tag: 'Dark' }, playerCount: 0, elapsedIdleMs: 0, cfg })).toThrow();
  });
});
