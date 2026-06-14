// DockerCompute — ComputePort over the Docker Engine via dockerode. Thin I/O glue: all the
// shape logic lives in ./mapping (unit-tested); this class is verified by the contract battery in
// docker-compute.integration.test.ts (requires a running daemon).

import Docker from 'dockerode';
import type { ComputeHandle, ComputePort, ComputeSpec, ComputeState } from '@bonfire/core';
import { toComputeState, toCreateOptions } from './mapping.js';

export class DockerCompute implements ComputePort {
  constructor(private readonly docker: Docker = new Docker()) {}

  async provision(spec: ComputeSpec): Promise<ComputeHandle> {
    const config = toCreateOptions(spec);
    const container = await this.docker.createContainer(config as Docker.ContainerCreateOptions);
    return { id: container.id };
  }

  async powerOn(handle: ComputeHandle): Promise<void> {
    await this.docker.getContainer(handle.id).start();
  }

  async powerOff(handle: ComputeHandle, opts?: { forced?: boolean }): Promise<void> {
    const container = this.docker.getContainer(handle.id);
    if (opts?.forced) {
      await container.kill();
    } else {
      await container.stop();
    }
  }

  async getState(handle: ComputeHandle): Promise<ComputeState> {
    try {
      return toComputeState(await this.docker.getContainer(handle.id).inspect());
    } catch (err) {
      if (isNotFound(err)) return { tag: 'Absent' };
      throw err;
    }
  }
}

function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { statusCode?: number }).statusCode === 404;
}
