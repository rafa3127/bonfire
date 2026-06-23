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
const docker = new Docker();

// Publishes a port so the contract can verify the surfaced address (ADR 0008). nginx listens on 80.
const spec: ComputeSpec = {
  name: NAME,
  image: IMAGE,
  env: {},
  ports: [{ port: 80, protocol: 'tcp' }],
  volumes: [],
};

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

computeContract('DockerCompute', () => new DockerCompute(docker), {
  spec,
  afterEach: removeIfExists,
});
