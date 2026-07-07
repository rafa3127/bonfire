import { describe, expect, it } from 'vitest';
import type { ComputeHandle, ComputeState } from '@bonfire/core';
import { watchReadiness } from './ready-watch.js';

const HANDLE: ComputeHandle = { id: 'palworld' };
const OPTS = { addressWaitMs: 30_000, pollIntervalMs: 10_000, timeoutMs: 30_000 };
const noSleep = (): Promise<void> => Promise.resolve();

// Compute whose state follows a script (one entry per getState, last repeats).
function scriptedCompute(script: ComputeState[]) {
  let i = 0;
  return {
    getState: () => Promise.resolve(script[Math.min(i++, script.length - 1)] as ComputeState),
  } as unknown as Parameters<typeof watchReadiness>[0]['compute'];
}

// A readiness probe whose answers follow a script (one entry per call, last repeats).
function scriptedProbe(script: boolean[]): () => Promise<boolean> {
  let i = 0;
  return () => Promise.resolve(script[Math.min(i++, script.length - 1)] as boolean);
}

describe('watchReadiness', () => {
  it('waits for the dynamic address, then announces the join address once the probe turns true', async () => {
    const compute = scriptedCompute([
      { tag: 'Starting' },
      { tag: 'Running', health: 'healthy' }, // running but no address yet
      { tag: 'Running', health: 'healthy', address: '34.1.2.3:8211' },
    ]);
    const posts: string[] = [];
    await watchReadiness(
      {
        compute,
        isReady: scriptedProbe([false, true]),
        post: (content) => {
          posts.push(content);
          return Promise.resolve();
        },
      },
      HANDLE,
      OPTS,
      noSleep,
    );
    expect(posts).toEqual(['🔥 The bonfire is ready — join at `34.1.2.3:8211`!']);
  });

  it('posts a warning when the VM never surfaces an address within the bound', async () => {
    const compute = scriptedCompute([{ tag: 'Starting' }]);
    const posts: string[] = [];
    await watchReadiness(
      {
        compute,
        isReady: () => {
          throw new Error('must not probe readiness without an address');
        },
        post: (c) => (posts.push(c), Promise.resolve()),
      },
      HANDLE,
      { ...OPTS, addressWaitMs: 20_000 },
      noSleep,
    );
    expect(posts).toEqual(['⚠️ The bonfire did not surface an address within 0 min — check the VM.']);
  });

  it('delegates the readiness timeout to announceWhenReady (its own warning)', async () => {
    const compute = scriptedCompute([{ tag: 'Running', health: 'healthy', address: '1.2.3.4:8211' }]);
    const posts: string[] = [];
    await watchReadiness(
      { compute, isReady: scriptedProbe([false]), post: (c) => (posts.push(c), Promise.resolve()) },
      HANDLE,
      OPTS,
      noSleep,
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatch(/did not become ready/);
  });

  it('uses the deps-provided sleep when none is passed explicitly', async () => {
    let slept = 0;
    const compute = scriptedCompute([{ tag: 'Starting' }, { tag: 'Running', health: 'healthy', address: 'h:1' }]);
    const posts: string[] = [];
    await watchReadiness(
      {
        compute,
        isReady: scriptedProbe([true]), // already up on the first probe -> nothing to announce
        post: (c) => (posts.push(c), Promise.resolve()),
        sleep: () => ((slept += 1), Promise.resolve()),
      },
      HANDLE,
      OPTS,
    );
    expect(slept).toBeGreaterThan(0);
    expect(posts).toHaveLength(0);
  });
});
