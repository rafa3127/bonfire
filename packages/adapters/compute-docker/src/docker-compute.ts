// DockerCompute — ComputePort over the Docker Engine via dockerode. Thin I/O glue: all the
// shape logic lives in ./mapping (unit-tested); this class is verified by the contract battery in
// docker-compute.integration.test.ts (requires a running daemon).

import { Readable } from 'node:stream';
import Docker from 'dockerode';
import type { ComputeHandle, ComputePort, ComputeSpec, ComputeState, StateBlob } from '@bonfire/core';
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
    try {
      if (opts?.forced) {
        await container.kill();
      } else {
        await container.stop();
      }
    } catch (err) {
      // Idempotent: already stopped (304) / not running (409) / gone (404) are no-ops.
      if (statusIn(err, [304, 409, 404])) return;
      throw err;
    }
  }

  async getState(handle: ComputeHandle): Promise<ComputeState> {
    try {
      const info = await this.docker.getContainer(handle.id).inspect();
      return toComputeState(info, hostAddress(info));
    } catch (err) {
      if (statusIn(err, [404])) return { tag: 'Absent' };
      throw err;
    }
  }

  async destroy(handle: ComputeHandle): Promise<void> {
    const container = this.docker.getContainer(handle.id);
    let volumes: string[] = [];
    try {
      volumes = await this.namedVolumes(container);
      await container.remove({ force: true });
    } catch (err) {
      if (!statusIn(err, [404])) throw err; // idempotent: already gone
    }
    for (const name of volumes) {
      try {
        await this.docker.getVolume(name).remove();
      } catch (err) {
        if (!statusIn(err, [404, 409])) throw err; // already gone / in use elsewhere
      }
    }
  }

  async exportState(handle: ComputeHandle): Promise<StateBlob> {
    const container = this.docker.getContainer(handle.id);
    const path = await this.savePath(container);
    // A Docker archive stream is a tar of `path`; a Node Readable is an AsyncIterable<Uint8Array>.
    const stream = await container.getArchive({ path });
    return stream as unknown as StateBlob;
  }

  async importState(handle: ComputeHandle, data: StateBlob): Promise<void> {
    const container = this.docker.getContainer(handle.id);
    const path = await this.savePath(container);
    // getArchive(path) tars the entry named basename(path); extract it back at the parent dir.
    const parent = path.replace(/\/[^/]+\/?$/, '') || '/';
    await container.putArchive(Readable.from(data), { path: parent });
  }

  private async savePath(container: Docker.Container): Promise<string> {
    const info = await container.inspect();
    const mount = info.Mounts?.find((m) => m.Type === 'volume') ?? info.Mounts?.[0];
    if (mount === undefined) {
      throw new Error('DockerCompute: container has no volume mount to export/import');
    }
    return mount.Destination;
  }

  private async namedVolumes(container: Docker.Container): Promise<string[]> {
    const info = await container.inspect();
    return (info.Mounts ?? [])
      .filter((m) => m.Type === 'volume' && typeof m.Name === 'string')
      .map((m) => m.Name as string);
  }
}

// The reachable address of a running container: 'localhost:<first published host port>'. Reads the
// inspect's port bindings; undefined when nothing is published. Lives in the I/O layer (like the
// Mounts parsing above), verified by the integration contract rather than the unit gate.
function hostAddress(info: Docker.ContainerInspectInfo): string | undefined {
  const ports = info.NetworkSettings?.Ports ?? {};
  for (const bindings of Object.values(ports)) {
    const hostPort = bindings?.[0]?.HostPort;
    if (hostPort) return `localhost:${hostPort}`;
  }
  return undefined;
}

function statusIn(err: unknown, codes: number[]): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    codes.includes((err as { statusCode?: number }).statusCode ?? -1)
  );
}
