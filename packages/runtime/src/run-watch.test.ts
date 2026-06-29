import { describe, expect, it } from 'vitest';
import { runWatch, type Pollable } from './run-watch.js';

describe('runWatch', () => {
  it('polls with advancing time until shouldContinue is false, sleeping between polls', async () => {
    const base = new Date('2026-06-14T00:00:00.000Z');
    const times: Date[] = [];
    const sleeps: number[] = [];
    let checks = 0;

    const target: Pollable = {
      poll: async (now) => {
        times.push(now);
      },
    };

    await runWatch(target, {
      pollIntervalMs: 1000,
      now: () => new Date(base.getTime() + times.length * 1000),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      shouldContinue: () => ++checks <= 5, // true,true,true,true,true,false -> 3 polls, 2 sleeps
    });

    expect(times.map((d) => d.getTime() - base.getTime())).toEqual([0, 1000, 2000]);
    expect(sleeps).toEqual([1000, 1000]);
  });

  it('falls back to the real-clock defaults when now/sleep/shouldContinue are omitted', async () => {
    // With no options, the loop uses its real-clock defaults (now=new Date, real sleep,
    // shouldContinue=always-true). We let poll throw on the very first call so the loop exits
    // before any real sleep happens — this exercises the default wiring without real timers.
    const target: Pollable = {
      poll: async () => {
        throw new Error('first-poll-stop');
      },
    };
    await expect(runWatch(target, { pollIntervalMs: 1 })).rejects.toThrow('first-poll-stop');
  });

  it('does not poll when shouldContinue is false from the start', async () => {
    let polled = false;
    const target: Pollable = {
      poll: async () => {
        polled = true;
      },
    };
    await runWatch(target, {
      pollIntervalMs: 1,
      shouldContinue: () => false,
      sleep: async () => {},
    });
    expect(polled).toBe(false);
  });
});
