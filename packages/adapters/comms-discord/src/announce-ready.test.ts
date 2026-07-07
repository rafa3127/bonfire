import { describe, expect, it } from 'vitest';
import { announceWhenReady } from './announce-ready.js';

const noSleep = () => Promise.resolve();

// A probe whose answers follow a script: one entry per call, last entry repeats.
function scriptedProbe(script: boolean[]): () => Promise<boolean> {
  let probe = 0;
  return () => Promise.resolve(script[Math.min(probe++, script.length - 1)] as boolean);
}

const OPTS = { pollIntervalMs: 10, timeoutMs: 30 };

describe('announceWhenReady', () => {
  it('stays silent when the probe already answers true on the first call (nothing was started)', async () => {
    const posts: string[] = [];
    await announceWhenReady(scriptedProbe([true]), async (m) => void posts.push(m), 'h:1', OPTS, noSleep);
    expect(posts).toEqual([]);
  });

  it('announces the join address once the probe turns true', async () => {
    const posts: string[] = [];
    await announceWhenReady(scriptedProbe([false, false, true]), async (m) => void posts.push(m), 'localhost:8211', OPTS, noSleep);
    expect(posts).toEqual(['🔥 The bonfire is ready — join at `localhost:8211`!']);
  });

  it('warns when the probe never turns true within the timeout', async () => {
    const posts: string[] = [];
    await announceWhenReady(scriptedProbe([false]), async (m) => void posts.push(m), 'h:1', OPTS, noSleep);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatch(/did not become ready/);
  });
});
