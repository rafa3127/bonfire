// Integration: runs the shared ComputePort contract against the REAL DockerCompute. Requires a
// running Docker daemon. Run with `pnpm test:integration`. Uses a long-running throwaway image
// (nginx) and removes the container before/after each test for isolation.

import Docker from 'dockerode';
import type { ComputeSpec } from '@bonfire/core';
import { computeContract } from '@bonfire/test-support';
import { afterAll, beforeAll } from 'vitest';
import { DockerCompute } from './docker-compute.js';

const NAME = 'bonfire-contract-compute';
const IMAGE = 'nginx:alpine';
const VOLUME = 'bonfire-contract-saves';
const docker = new Docker();

// Publishes a port so the contract can verify the surfaced address (ADR 0008), and mounts a named
// volume so the contract can exercise the persistence round-trip (ADR 0006) — DockerCompute's
// export/import work on the container's volume, like the real game spec.
const spec: ComputeSpec = {
  name: NAME,
  image: IMAGE,
  env: {},
  ports: [{ port: 80, protocol: 'tcp' }],
  volumes: [{ name: VOLUME, mountPath: '/bonfire-data' }],
};

async function removeIfExists(): Promise<void> {
  try {
    await docker.getContainer(NAME).remove({ force: true });
  } catch {
    // container not present — nothing to remove
  }
  try {
    await docker.getVolume(VOLUME).remove();
  } catch {
    // volume not present (or already removed by destroy) — nothing to remove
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

computeContract('DockerCompute', () => new DockerCompute(docker), {
  spec,
  afterEach: removeIfExists,
});
