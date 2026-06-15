// Integration: the Milestone 2 unreachable -> forced power-off path against REAL Docker. Proves the
// new cross-port behavior end to end: when the domain decides a forced PowerOff (server unreachable
// past the grace), a real container is actually killed. The game server is a controllable stub
// (reachability is the variable under test); the compute side is the real DockerCompute. This logic
// is game-agnostic, so a throwaway nginx stands in for the game container. Requires a running Docker
// daemon. Run with `pnpm test:integration`. Time is injected, so no real waiting is needed.

import Docker from 'dockerode';
import type { ComputeSpec, SessionConfig } from '@bonfire/core';
import { FakeComms, FakeGameServer } from '@bonfire/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DockerCompute } from '@bonfire/compute-docker';
import { WatchEngine } from './watch-engine.js';

const NAME = 'bonfire-it-unreachable';
const IMAGE = 'nginx:alpine';
const docker = new Docker();

const spec: ComputeSpec = { name: NAME, image: IMAGE, env: {}, ports: [], volumes: [] };

const cfg: SessionConfig = {
  emberGraceMs: 300_000,
  kindleTimeoutMs: 120_000,
  dousingTimeoutMs: 60_000,
  unreachableGraceMs: 90_000,
  defaultGraceSeconds: 30,
};

const t0 = new Date('2026-06-15T12:00:00.000Z');
const at = (ms: number): Date => new Date(t0.getTime() + ms);

async function removeIfExists(): Promise<void> {
  try {
    await docker.getContainer(NAME).remove({ force: true });
  } catch {
    // container not present — nothing to remove
  }
}

function pullImage(image: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    docker.pull(image, (err: Error | null, stream: NodeJS.ReadableStream) => {
      if (err) {
        reject(err);
        return;
      }
      docker.modem.followProgress(stream, (progressErr: Error | null) => {
        if (progressErr) reject(progressErr);
        else resolve();
      });
    });
  });
}

beforeAll(async () => {
  await pullImage(IMAGE);
  await removeIfExists();
}, 180_000);

afterAll(removeIfExists);

describe('WatchEngine + DockerCompute (integration)', () => {
  it('kills a real container when the server is unreachable past the grace', async () => {
    const compute = new DockerCompute(docker);
    const game = new FakeGameServer();
    const comms = new FakeComms();
    const engine = new WatchEngine({ compute, game, comms }, cfg, spec);

    // kindle: provision + power on a REAL container.
    game.setReachable(true);
    game.setPlayers([{ name: 'tester' }]);
    await engine.dispatch({ tag: 'Kindle', at: at(0) });
    const handle = engine.runtimeContext.handle;
    if (handle === undefined) throw new Error('expected a provisioned handle');
    expect((await compute.getState(handle)).tag).toBe('Running');

    // a poll observes players -> LIT.
    await engine.poll(at(1_000));
    expect(engine.currentState.tag).toBe('Lit');

    // the game server stops answering mid-session.
    game.setReachable(false);
    await engine.poll(at(2_000)); // arms the unreachable countdown
    expect(engine.currentState.tag).toBe('Lit');

    // grace elapses -> the domain forces a PowerOff -> the REAL container is killed.
    await engine.poll(at(2_000 + cfg.unreachableGraceMs));
    expect(engine.currentState.tag).toBe('Dark');
    expect((await compute.getState(handle)).tag).not.toBe('Running');
    expect(comms.notifications).toContainEqual({ tag: 'Error', message: 'server unreachable' });
  }, 60_000);
});
