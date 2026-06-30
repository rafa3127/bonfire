import { describe, expect, it } from 'vitest';
import { classify, type ServerObservation, type SweepConfig } from './policy.js';

const cfg: SweepConfig = { hibernateGraceMs: 3_600_000, staleHeartbeatMs: 120_000 };

const obs = (over: Partial<ServerObservation>): ServerObservation => ({
  name: 'palworld',
  state: 'running',
  stoppedForMs: null,
  heartbeatAgeMs: null,
  ...over,
});

describe('classify', () => {
  it('running with a fresh heartbeat -> none', () => {
    expect(classify(obs({ state: 'running', heartbeatAgeMs: 30_000 }), cfg).action).toBe('none');
  });

  it('running with no heartbeat yet -> none (never force-stop a booting server)', () => {
    expect(classify(obs({ state: 'running', heartbeatAgeMs: null }), cfg).action).toBe('none');
  });

  it('running with a stale heartbeat -> force-stop (the watcher died = a leak)', () => {
    const d = classify(obs({ state: 'running', heartbeatAgeMs: 200_000 }), cfg);
    expect(d.action).toBe('force-stop');
    expect(d.reason).toMatch(/stale/);
  });

  it('stopped past the hibernate grace -> hibernate', () => {
    const d = classify(obs({ state: 'stopped', stoppedForMs: 7_200_000 }), cfg);
    expect(d.action).toBe('hibernate');
    expect(d.reason).toMatch(/rested/);
  });

  it('stopped within the hibernate grace -> none', () => {
    expect(classify(obs({ state: 'stopped', stoppedForMs: 60_000 }), cfg).action).toBe('none');
  });

  it('stopped with an unknown stop time -> none', () => {
    expect(classify(obs({ state: 'stopped', stoppedForMs: null }), cfg).action).toBe('none');
  });

  it('a transitional state -> none', () => {
    expect(classify(obs({ state: 'other' }), cfg).action).toBe('none');
  });
});
