// Integration: DockerCompute export/import/destroy round-trip against REAL Docker (ADR 0006). Seeds a
// sentinel file into the named volume, exports the state, destroys the resource, re-provisions a fresh
// one, imports the archived state, and verifies the sentinel is restored byte-for-byte. Requires a
// running Docker daemon. Run with `pnpm test:integration`.

import Docker from 'dockerode';
import type { ComputeSpec, StateBlob } from '@bonfire/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DockerCompute } from './docker-compute.js';

const IMAGE = 'busybox:latest';
const NAME = 'bonfire-it-archive';
const VOL = 'bonfire-it-archive-vol';
const MOUNT = '/data';
const docker = new Docker();

const spec: ComputeSpec = {
  name: NAME,
  image: IMAGE,
  env: {},
  ports: [],
  volumes: [{ name: VOL, mountPath: MOUNT }],
};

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

async function cleanup(): Promise<void> {
  try {
    await docker.getContainer(NAME).remove({ force: true });
  } catch {
    /* not present */
  }
  try {
    await docker.getVolume(VOL).remove();
  } catch {
    /* not present */
  }
}

// Run a throwaway busybox that mounts the named volume; resolve with its exit code.
async function busyboxExit(script: string): Promise<number> {
  const container = await docker.createContainer({
    Image: IMAGE,
    Cmd: ['sh', '-c', script],
    HostConfig: { Binds: [`${VOL}:${MOUNT}`] },
  });
  await container.start();
  const result = await container.wait();
  await container.remove({ force: true });
  return result.StatusCode;
}

async function collect(blob: StateBlob): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of blob) chunks.push(chunk);
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function replay(bytes: Uint8Array): StateBlob {
  return (async function* () {
    yield bytes;
  })();
}

beforeAll(async () => {
  await pullImage(IMAGE);
  await cleanup();
}, 180_000);

afterAll(cleanup);

describe('DockerCompute export/import/destroy (integration)', () => {
  it('round-trips the saved state across destroy + re-provision', async () => {
    const compute = new DockerCompute(docker);

    // provision (creates the container + named volume), then seed a sentinel into the volume.
    const h1 = await compute.provision(spec);
    expect(await busyboxExit(`printf hello > ${MOUNT}/sentinel.txt`)).toBe(0);

    // export the state, buffered so it survives the (single-use) stream.
    const archived = await collect(await compute.exportState(h1));
    expect(archived.length).toBeGreaterThan(0);

    // destroy -> container + volume gone.
    await compute.destroy(h1);
    expect((await compute.getState(h1)).tag).toBe('Absent');

    // re-provision -> a fresh, empty volume (sentinel absent).
    const h2 = await compute.provision(spec);
    expect(await busyboxExit(`[ ! -f ${MOUNT}/sentinel.txt ]`)).toBe(0);

    // import the archived state -> the sentinel is restored with its exact content.
    await compute.importState(h2, replay(archived));
    expect(await busyboxExit(`[ "$(cat ${MOUNT}/sentinel.txt)" = hello ]`)).toBe(0);

    await compute.destroy(h2);
  }, 120_000);
});
