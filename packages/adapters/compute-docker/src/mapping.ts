// Pure mapping between the domain's ComputeSpec/ComputeState and Docker's wire shapes. Kept free of
// any dockerode import so it is decoupled from the SDK's exact types and 100% unit-testable. The
// adapter casts these structural types to dockerode's at the single I/O boundary.

import type { ComputeSpec, ComputeState } from '@bonfire/core';

// Structural subset of dockerode's ContainerCreateOptions that we actually produce.
export interface ContainerCreateConfig {
  name: string;
  Image: string;
  Env: string[];
  ExposedPorts: Record<string, Record<string, never>>;
  HostConfig: {
    PortBindings: Record<string, Array<{ HostPort: string }>>;
    Mounts: Array<{ Type: 'volume'; Source: string; Target: string }>;
  };
  platform?: string;
}

const portKey = (p: ComputeSpec['ports'][number]): string => `${p.port}/${p.protocol}`;

export function toCreateOptions(spec: ComputeSpec): ContainerCreateConfig {
  const ExposedPorts: Record<string, Record<string, never>> = {};
  const PortBindings: Record<string, Array<{ HostPort: string }>> = {};
  for (const p of spec.ports) {
    const key = portKey(p);
    ExposedPorts[key] = {};
    PortBindings[key] = [{ HostPort: String(p.hostPort ?? p.port) }];
  }

  const config: ContainerCreateConfig = {
    name: spec.name,
    Image: spec.image,
    Env: Object.entries(spec.env).map(([k, v]) => `${k}=${v}`),
    ExposedPorts,
    HostConfig: {
      PortBindings,
      Mounts: spec.volumes.map((v) => ({ Type: 'volume', Source: v.name, Target: v.mountPath })),
    },
  };
  if (spec.platform !== undefined) config.platform = spec.platform;
  return config;
}

// Structural subset of dockerode's ContainerInspectInfo that we read.
export interface InspectLike {
  State: {
    Status: string;
    ExitCode?: number;
    Error?: string;
    Health?: { Status: string } | undefined;
  };
}

// `address` (e.g. 'localhost:8211') is extracted from the running container's port bindings by the
// I/O layer (docker-compute.ts) and passed in here — kept out of this pure mapping so it stays a
// trivial, fully-covered shape function. Only attached when Running.
export function toComputeState(inspect: InspectLike, address?: string): ComputeState {
  const { Status, ExitCode, Error: stateError, Health } = inspect.State;
  switch (Status) {
    case 'running': {
      const health = mapHealth(Health?.Status);
      return address === undefined ? { tag: 'Running', health } : { tag: 'Running', health, address };
    }
    case 'restarting':
      return { tag: 'Starting' };
    case 'created':
    case 'paused':
    case 'removing':
      return { tag: 'Stopped' };
    case 'exited':
      return ExitCode !== undefined && ExitCode !== 0
        ? { tag: 'Failed', reason: stateError ?? `exited with code ${ExitCode}` }
        : { tag: 'Stopped' };
    case 'dead':
      return { tag: 'Failed', reason: stateError ?? 'container is dead' };
    default:
      return { tag: 'Failed', reason: `unknown docker status '${Status}'` };
  }
}

function mapHealth(status: string | undefined): 'starting' | 'healthy' | 'unhealthy' {
  switch (status) {
    case 'starting':
      return 'starting';
    case 'unhealthy':
      return 'unhealthy';
    // 'healthy' or no healthcheck defined => treat a running container as healthy.
    default:
      return 'healthy';
  }
}
