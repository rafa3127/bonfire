import { describe, expect, it } from 'vitest';
import { reduce } from './reduce.js';
import type { SessionCommand, SessionConfig, SessionEvent, SessionState } from './session.js';

// Transition table + invariants — docs/03-domain-spec.md.

const cfg: SessionConfig = {
  emberGraceMs: 300_000, // 5 min
  kindleTimeoutMs: 120_000, // 2 min
  dousingTimeoutMs: 60_000, // 1 min
  unreachableGraceMs: 90_000, // 1.5 min
  defaultGraceSeconds: 30,
};

const t0 = new Date('2026-06-14T12:00:00.000Z');
const at = (msAfterT0: number): Date => new Date(t0.getTime() + msAfterT0);

const stateChanged = (from: string, to: string): SessionCommand => ({
  tag: 'Notify',
  notification: { tag: 'StateChanged', from, to },
});

describe('reduce — Dark', () => {
  it('Kindle -> Kindling, provisions and announces', () => {
    const r = reduce({ tag: 'Dark' }, { tag: 'Kindle', at: t0 }, cfg);
    expect(r.state).toEqual({ tag: 'Kindling', since: t0 });
    expect(r.commands).toEqual([{ tag: 'Provision' }, stateChanged('Dark', 'Kindling')]);
  });

  it('ignores other events', () => {
    for (const event of [
      { tag: 'Rest', at: t0 },
      { tag: 'Tick', at: t0 },
      { tag: 'PoweredOff', at: t0 },
    ] satisfies SessionEvent[]) {
      const r = reduce({ tag: 'Dark' }, event, cfg);
      expect(r.state).toEqual({ tag: 'Dark' });
      expect(r.commands).toEqual([]);
    }
  });
});

describe('reduce — Kindling', () => {
  const kindling: SessionState = { tag: 'Kindling', since: t0 };

  it('Provisioned -> PowerOn, stays Kindling', () => {
    const r = reduce(kindling, { tag: 'Provisioned', at: at(1000) }, cfg);
    expect(r.state).toEqual(kindling);
    expect(r.commands).toEqual([{ tag: 'PowerOn' }]);
  });

  it('PlayersObserved -> Lit (server reachable)', () => {
    const r = reduce(kindling, { tag: 'PlayersObserved', count: 2, at: at(5000) }, cfg);
    expect(r.state).toEqual({ tag: 'Lit', players: 2, lastSeenActive: at(5000) });
    expect(r.commands).toEqual([
      stateChanged('Kindling', 'Lit'),
      { tag: 'Notify', notification: { tag: 'PlayersUpdate', count: 2 } },
    ]);
  });

  it('Tick within timeout is a no-op', () => {
    const r = reduce(kindling, { tag: 'Tick', at: at(cfg.kindleTimeoutMs) }, cfg);
    expect(r.state).toEqual(kindling);
    expect(r.commands).toEqual([]);
  });

  it('Tick past timeout -> Dark, forced power off', () => {
    const r = reduce(kindling, { tag: 'Tick', at: at(cfg.kindleTimeoutMs + 1) }, cfg);
    expect(r.state).toEqual({ tag: 'Dark' });
    expect(r.commands).toEqual([
      { tag: 'PowerOff', forced: true },
      { tag: 'Notify', notification: { tag: 'Error', message: 'kindle timeout' } },
      stateChanged('Kindling', 'Dark'),
    ]);
  });

  it('Rest -> Dark, power off without save (no loaded world)', () => {
    const r = reduce(kindling, { tag: 'Rest', at: at(2000) }, cfg);
    expect(r.state).toEqual({ tag: 'Dark' });
    expect(r.commands).toEqual([
      { tag: 'PowerOff', forced: false },
      { tag: 'Notify', notification: { tag: 'GoingDark', reason: 'operator' } },
      stateChanged('Kindling', 'Dark'),
    ]);
    expect(r.commands).not.toContainEqual(
      expect.objectContaining({ tag: 'SaveAndShutdown' }),
    );
  });

  it('PoweredOff -> Dark', () => {
    const r = reduce(kindling, { tag: 'PoweredOff', at: at(3000) }, cfg);
    expect(r.state).toEqual({ tag: 'Dark' });
    expect(r.commands).toEqual([stateChanged('Kindling', 'Dark')]);
  });

  it('ignores Unreachable while booting (kindleTimeoutMs governs a stuck boot)', () => {
    const r = reduce(kindling, { tag: 'Unreachable', at: at(5000) }, cfg);
    expect(r.state).toEqual(kindling);
    expect(r.commands).toEqual([]);
  });
});

describe('reduce — Lit', () => {
  const lit: SessionState = { tag: 'Lit', players: 2, lastSeenActive: t0 };

  it('PlayersObserved with a changed count refreshes and announces', () => {
    const r = reduce(lit, { tag: 'PlayersObserved', count: 3, at: at(1000) }, cfg);
    expect(r.state).toEqual({ tag: 'Lit', players: 3, lastSeenActive: at(1000) });
    expect(r.commands).toEqual([{ tag: 'Notify', notification: { tag: 'PlayersUpdate', count: 3 } }]);
  });

  it('PlayersObserved with the same count refreshes activity but stays silent', () => {
    const r = reduce(lit, { tag: 'PlayersObserved', count: 2, at: at(1000) }, cfg);
    expect(r.state).toEqual({ tag: 'Lit', players: 2, lastSeenActive: at(1000) });
    expect(r.commands).toEqual([]);
  });

  it('PlayersObserved(0) -> Embers', () => {
    const r = reduce(lit, { tag: 'PlayersObserved', count: 0, at: at(1000) }, cfg);
    expect(r.state).toEqual({ tag: 'Embers', emberSince: at(1000), players: 0 });
    expect(r.commands).toEqual([stateChanged('Lit', 'Embers')]);
  });

  it('Rest -> Dousing(operator) with save before shutdown', () => {
    const r = reduce(lit, { tag: 'Rest', at: at(1000) }, cfg);
    expect(r.state).toEqual({ tag: 'Dousing', since: at(1000), reason: 'operator' });
    expect(r.commands).toEqual([
      { tag: 'SaveAndShutdown', graceSeconds: cfg.defaultGraceSeconds },
      { tag: 'Notify', notification: { tag: 'GoingDark', reason: 'operator' } },
      stateChanged('Lit', 'Dousing'),
    ]);
  });

  it('Tick is a no-op (there are players, server reachable)', () => {
    const r = reduce(lit, { tag: 'Tick', at: at(999_999) }, cfg);
    expect(r.state).toEqual(lit);
    expect(r.commands).toEqual([]);
  });

  it('Unreachable starts the countdown (sets unreachableSince), no commands', () => {
    const r = reduce(lit, { tag: 'Unreachable', at: at(1000) }, cfg);
    expect(r.state).toEqual({ tag: 'Lit', players: 2, lastSeenActive: t0, unreachableSince: at(1000) });
    expect(r.commands).toEqual([]);
  });

  it('a repeated Unreachable does not reset unreachableSince (invariant 7)', () => {
    const unreachable: SessionState = { tag: 'Lit', players: 2, lastSeenActive: t0, unreachableSince: at(1000) };
    const r = reduce(unreachable, { tag: 'Unreachable', at: at(5000) }, cfg);
    expect(r.state).toEqual(unreachable); // still at(1000)
    expect(r.commands).toEqual([]);
  });

  it('a successful PlayersObserved clears unreachableSince', () => {
    const unreachable: SessionState = { tag: 'Lit', players: 2, lastSeenActive: t0, unreachableSince: at(1000) };
    const r = reduce(unreachable, { tag: 'PlayersObserved', count: 2, at: at(2000) }, cfg);
    expect(r.state).toEqual({ tag: 'Lit', players: 2, lastSeenActive: at(2000) }); // no unreachableSince
  });

  it('Tick within the unreachable grace is a no-op', () => {
    const unreachable: SessionState = { tag: 'Lit', players: 2, lastSeenActive: t0, unreachableSince: at(1000) };
    const r = reduce(unreachable, { tag: 'Tick', at: at(1000 + cfg.unreachableGraceMs - 1) }, cfg);
    expect(r.state).toEqual(unreachable);
    expect(r.commands).toEqual([]);
  });

  it('Tick past the unreachable grace -> Dark, forced power off, NO save', () => {
    const unreachable: SessionState = { tag: 'Lit', players: 2, lastSeenActive: t0, unreachableSince: at(1000) };
    const r = reduce(unreachable, { tag: 'Tick', at: at(1000 + cfg.unreachableGraceMs) }, cfg);
    expect(r.state).toEqual({ tag: 'Dark' });
    expect(r.commands).toEqual([
      { tag: 'PowerOff', forced: true },
      { tag: 'Notify', notification: { tag: 'Error', message: 'server unreachable' } },
      stateChanged('Lit', 'Dark'),
    ]);
    expect(r.commands).not.toContainEqual(expect.objectContaining({ tag: 'SaveAndShutdown' }));
  });
});

describe('reduce — Embers', () => {
  const embers: SessionState = { tag: 'Embers', emberSince: t0, players: 0 };

  it('PlayersObserved(>0) -> Lit (reignite)', () => {
    const r = reduce(embers, { tag: 'PlayersObserved', count: 1, at: at(10_000) }, cfg);
    expect(r.state).toEqual({ tag: 'Lit', players: 1, lastSeenActive: at(10_000) });
    expect(r.commands).toEqual([
      stateChanged('Embers', 'Lit'),
      { tag: 'Notify', notification: { tag: 'PlayersUpdate', count: 1 } },
    ]);
  });

  it('PlayersObserved(0) keeps counting without resetting emberSince', () => {
    const r = reduce(embers, { tag: 'PlayersObserved', count: 0, at: at(120_000) }, cfg);
    expect(r.state).toEqual(embers); // emberSince still t0 (invariant 4)
    expect(r.commands).toEqual([]);
  });

  it('Tick within grace is a no-op', () => {
    const r = reduce(embers, { tag: 'Tick', at: at(cfg.emberGraceMs - 1) }, cfg);
    expect(r.state).toEqual(embers);
    expect(r.commands).toEqual([]);
  });

  it('Tick at/after grace -> Dousing(idle) with save before shutdown', () => {
    const r = reduce(embers, { tag: 'Tick', at: at(cfg.emberGraceMs) }, cfg);
    expect(r.state).toEqual({ tag: 'Dousing', since: at(cfg.emberGraceMs), reason: 'idle' });
    expect(r.commands).toEqual([
      { tag: 'SaveAndShutdown', graceSeconds: cfg.defaultGraceSeconds },
      { tag: 'Notify', notification: { tag: 'GoingDark', reason: 'idle' } },
      stateChanged('Embers', 'Dousing'),
    ]);
  });

  it('Rest -> Dousing(operator)', () => {
    const r = reduce(embers, { tag: 'Rest', at: at(1000) }, cfg);
    expect(r.state).toEqual({ tag: 'Dousing', since: at(1000), reason: 'operator' });
    expect(r.commands).toContainEqual({ tag: 'SaveAndShutdown', graceSeconds: cfg.defaultGraceSeconds });
  });

  it('Unreachable starts the countdown (keeps emberSince), no commands', () => {
    const r = reduce(embers, { tag: 'Unreachable', at: at(10_000) }, cfg);
    expect(r.state).toEqual({ tag: 'Embers', emberSince: t0, players: 0, unreachableSince: at(10_000) });
    expect(r.commands).toEqual([]);
  });

  it('a repeated Unreachable does not reset unreachableSince (invariant 7)', () => {
    const unreachable: SessionState = { tag: 'Embers', emberSince: t0, players: 0, unreachableSince: at(10_000) };
    const r = reduce(unreachable, { tag: 'Unreachable', at: at(20_000) }, cfg);
    expect(r.state).toEqual(unreachable);
    expect(r.commands).toEqual([]);
  });

  it('PlayersObserved(0) while unreachable clears unreachableSince and resumes the idle countdown', () => {
    const unreachable: SessionState = { tag: 'Embers', emberSince: t0, players: 0, unreachableSince: at(10_000) };
    const r = reduce(unreachable, { tag: 'PlayersObserved', count: 0, at: at(20_000) }, cfg);
    expect(r.state).toEqual({ tag: 'Embers', emberSince: t0, players: 0 }); // no unreachableSince, emberSince intact
    expect(r.commands).toEqual([]);
  });

  it('the idle path is suspended while unreachable (no doomed SaveAndShutdown, invariant 8)', () => {
    // emberSince far in the past so the idle grace WOULD have fired if it were not suspended.
    const unreachable: SessionState = { tag: 'Embers', emberSince: t0, players: 0, unreachableSince: at(10_000) };
    const r = reduce(unreachable, { tag: 'Tick', at: at(10_000 + cfg.unreachableGraceMs - 1) }, cfg);
    expect(r.state).toEqual(unreachable);
    expect(r.commands).toEqual([]);
  });

  it('Tick past the unreachable grace -> Dark, forced power off, NO save', () => {
    const unreachable: SessionState = { tag: 'Embers', emberSince: t0, players: 0, unreachableSince: at(10_000) };
    const r = reduce(unreachable, { tag: 'Tick', at: at(10_000 + cfg.unreachableGraceMs) }, cfg);
    expect(r.state).toEqual({ tag: 'Dark' });
    expect(r.commands).toEqual([
      { tag: 'PowerOff', forced: true },
      { tag: 'Notify', notification: { tag: 'Error', message: 'server unreachable' } },
      stateChanged('Embers', 'Dark'),
    ]);
    expect(r.commands).not.toContainEqual(expect.objectContaining({ tag: 'SaveAndShutdown' }));
  });
});

describe('reduce — Dousing', () => {
  const dousing: SessionState = { tag: 'Dousing', since: t0, reason: 'idle' };

  it('PoweredOff -> Dark', () => {
    const r = reduce(dousing, { tag: 'PoweredOff', at: at(1000) }, cfg);
    expect(r.state).toEqual({ tag: 'Dark' });
    expect(r.commands).toEqual([stateChanged('Dousing', 'Dark')]);
  });

  it('Tick within timeout is a no-op', () => {
    const r = reduce(dousing, { tag: 'Tick', at: at(cfg.dousingTimeoutMs) }, cfg);
    expect(r.state).toEqual(dousing);
    expect(r.commands).toEqual([]);
  });

  it('Tick past timeout -> Dark, forced power off', () => {
    const r = reduce(dousing, { tag: 'Tick', at: at(cfg.dousingTimeoutMs + 1) }, cfg);
    expect(r.state).toEqual({ tag: 'Dark' });
    expect(r.commands).toEqual([
      { tag: 'PowerOff', forced: true },
      { tag: 'Notify', notification: { tag: 'Error', message: 'forced poweroff' } },
      stateChanged('Dousing', 'Dark'),
    ]);
  });

  it('shutdown in progress is not interrupted by player observations', () => {
    const r = reduce(dousing, { tag: 'PlayersObserved', count: 5, at: at(1000) }, cfg);
    expect(r.state).toEqual(dousing);
    expect(r.commands).toEqual([]);
  });
});

describe('reduce — invariants', () => {
  const sampleStates: SessionState[] = [
    { tag: 'Dark' },
    { tag: 'Kindling', since: t0 },
    { tag: 'Lit', players: 2, lastSeenActive: t0 },
    { tag: 'Lit', players: 2, lastSeenActive: t0, unreachableSince: t0 },
    { tag: 'Embers', emberSince: t0, players: 0 },
    { tag: 'Embers', emberSince: t0, players: 0, unreachableSince: t0 },
    { tag: 'Dousing', since: t0, reason: 'operator' },
  ];
  const sampleEvents: SessionEvent[] = [
    { tag: 'Kindle', at: at(1000) },
    { tag: 'Rest', at: at(1000) },
    { tag: 'Provisioned', at: at(1000) },
    { tag: 'PoweredOff', at: at(1000) },
    { tag: 'PlayersObserved', count: 0, at: at(1000) },
    { tag: 'PlayersObserved', count: 3, at: at(1000) },
    { tag: 'Unreachable', at: at(1000) },
    { tag: 'Tick', at: at(10_000_000) }, // far future: triggers every timeout/grace
  ];

  it('is total: every (state, event) returns a well-formed result, never throws', () => {
    for (const state of sampleStates) {
      for (const event of sampleEvents) {
        const r = reduce(state, event, cfg);
        expect(typeof r.state.tag).toBe('string');
        expect(Array.isArray(r.commands)).toBe(true);
      }
    }
  });

  it('is pure: same input -> same output, and inputs are not mutated', () => {
    for (const state of sampleStates) {
      for (const event of sampleEvents) {
        const stateBefore = structuredClone(state);
        const eventBefore = structuredClone(event);
        const a = reduce(state, event, cfg);
        const b = reduce(state, event, cfg);
        expect(a).toEqual(b);
        expect(state).toEqual(stateBefore);
        expect(event).toEqual(eventBefore);
      }
    }
  });

  it('every shutdown from a loaded world saves before powering off', () => {
    // From Lit/Embers, a Rest must emit SaveAndShutdown and never a (forced) PowerOff in the same step.
    const loadedWorldStates: SessionState[] = [
      { tag: 'Lit', players: 2, lastSeenActive: t0 },
      { tag: 'Embers', emberSince: t0, players: 0 },
    ];
    for (const state of loadedWorldStates) {
      const r = reduce(state, { tag: 'Rest', at: at(1000) }, cfg);
      expect(r.commands).toContainEqual({ tag: 'SaveAndShutdown', graceSeconds: cfg.defaultGraceSeconds });
      expect(r.commands).not.toContainEqual(expect.objectContaining({ tag: 'PowerOff' }));
    }
  });
});

describe('reduce — scenarios (derived from the spec)', () => {
  it('happy cycle: Dark -> Kindling -> (PowerOn) -> Lit', () => {
    let s: SessionState = { tag: 'Dark' };
    s = reduce(s, { tag: 'Kindle', at: at(0) }, cfg).state;
    expect(s.tag).toBe('Kindling');
    s = reduce(s, { tag: 'Provisioned', at: at(1000) }, cfg).state;
    expect(s.tag).toBe('Kindling');
    s = reduce(s, { tag: 'PlayersObserved', count: 2, at: at(2000) }, cfg).state;
    expect(s).toEqual({ tag: 'Lit', players: 2, lastSeenActive: at(2000) });
  });

  it('auto-rest: Lit -> Embers -> (grace) -> Dousing -> Dark', () => {
    let s: SessionState = { tag: 'Lit', players: 1, lastSeenActive: t0 };
    s = reduce(s, { tag: 'PlayersObserved', count: 0, at: at(0) }, cfg).state;
    expect(s).toEqual({ tag: 'Embers', emberSince: at(0), players: 0 });
    s = reduce(s, { tag: 'Tick', at: at(cfg.emberGraceMs - 1) }, cfg).state;
    expect(s.tag).toBe('Embers'); // still within grace
    const doused = reduce(s, { tag: 'Tick', at: at(cfg.emberGraceMs) }, cfg);
    expect(doused.state).toEqual({ tag: 'Dousing', since: at(cfg.emberGraceMs), reason: 'idle' });
    s = reduce(doused.state, { tag: 'PoweredOff', at: at(cfg.emberGraceMs + 5000) }, cfg).state;
    expect(s).toEqual({ tag: 'Dark' });
  });

  it('reignite: Embers -> Lit without shutting down', () => {
    const embers: SessionState = { tag: 'Embers', emberSince: t0, players: 0 };
    const r = reduce(embers, { tag: 'PlayersObserved', count: 4, at: at(1000) }, cfg);
    expect(r.state).toEqual({ tag: 'Lit', players: 4, lastSeenActive: at(1000) });
    expect(r.commands).not.toContainEqual(expect.objectContaining({ tag: 'SaveAndShutdown' }));
  });
});
