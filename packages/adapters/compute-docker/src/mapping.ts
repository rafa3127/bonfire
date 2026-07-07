// Pure mapping between the domain's ComputeSpec/ComputeState and Docker's wire shapes. Kept free of
// any dockerode import so it is decoupled from the SDK's exact types and 100% unit-testable. The
// adapter casts these structural types to dockerode's at the single I/O boundary.

import type { ComputeSpec, ComputeState } from '@bonfire/core';

// Structural subset of dockerode's ContainerCreateOptions that we actually produce.
export interface ContainerCreateConfig {
  name: string;
  Image: string;
  Env: string[];
  Labels?: Record<string, string>;
  ExposedPorts: Record<string, Record<string, never>>;
  HostConfig: {
    PortBindings: Record<string, Array<{ HostPort: string }>>;
    Mounts: Array<{ Type: 'volume'; Source: string; Target: string }>;
  };
  platform?: string;
}

// The spec's primary port (ports[0] — the one players join on) recorded on the container, so that
// getState can report THAT binding as the address rather than whichever entry Docker's unordered
// port map yields first (e.g. RCON). Same pattern as GceCompute's primary-port label.
export const PRIMARY_PORT_LABEL = 'bonfire.primary-port';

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
  const primaryPort = spec.ports[0];
  if (primaryPort !== undefined) config.Labels = { [PRIMARY_PORT_LABEL]: String(primaryPort.port) };
  if (spec.platform !== undefined) config.platform = spec.platform;
  return config;
}

// Structural subset of an inspect's NetworkSettings.Ports.
export interface PortBindingsLike {
  [portAndProtocol: string]: Array<{ HostPort: string }> | null | undefined;
}

// The reachable address of a running container: 'localhost:<published host port>'. Docker returns
// the port map unordered, so "the first binding" may be any of them — prefer the binding of the
// labeled primary port; containers created before the label existed (or with an unpublished primary)
// fall back to the first published binding. Undefined when nothing is published.
export function primaryAddress(
  labels: Record<string, string> | undefined,
  ports: PortBindingsLike,
): string | undefined {
  const primary = labels?.[PRIMARY_PORT_LABEL];
  if (primary !== undefined) {
    for (const [key, bindings] of Object.entries(ports)) {
      const hostPort = bindings?.[0]?.HostPort;
      if (hostPort !== undefined && key.startsWith(`${primary}/`)) return `localhost:${hostPort}`;
    }
  }
  for (const bindings of Object.values(ports)) {
    const hostPort = bindings?.[0]?.HostPort;
    if (hostPort !== undefined) return `localhost:${hostPort}`;
  }
  return undefined;
}

// Structural subset of dockerode's ContainerInspectInfo that we read.
export interface InspectLike {
  State: {
    Status: string;
    ExitCode?: number;
    Error?: string;
    OOMKilled?: boolean;
    Health?: { Status: string } | undefined;
  };
}

// 128 + SIGKILL(9) / SIGTERM(15): the exit codes a container gets from `docker kill` / `docker stop`
// — i.e. from this adapter's own powerOff. An exit by these signals is a deliberately Stopped
// server, not a crash; the OOM-killer (which also delivers 137) is the exception and IS a failure.
const SIGNAL_EXIT_CODES = new Set([137, 143]);

// `address` (e.g. 'localhost:8211') is extracted from the running container's port bindings by the
// I/O layer (docker-compute.ts) and passed in here — kept out of this pure mapping so it stays a
// trivial, fully-covered shape function. Only attached when Running.
export function toComputeState(inspect: InspectLike, address?: string): ComputeState {
  const { Status, ExitCode, Error: stateError, OOMKilled, Health } = inspect.State;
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
    case 'exited': {
      if (OOMKilled === true) return { tag: 'Failed', reason: 'killed: out of memory' };
      if (ExitCode === undefined || ExitCode === 0 || SIGNAL_EXIT_CODES.has(ExitCode)) return { tag: 'Stopped' };
      // Docker reports State.Error as '' in most failures — fall back on the code, never reply an
      // empty reason (`||`, not `??`).
      return { tag: 'Failed', reason: stateError || `exited with code ${ExitCode}` };
    }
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
