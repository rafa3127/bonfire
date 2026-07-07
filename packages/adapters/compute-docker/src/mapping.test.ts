import { describe, expect, it } from 'vitest';
import type { ComputeSpec } from '@bonfire/core';
import { type InspectLike, PRIMARY_PORT_LABEL, primaryAddress, toComputeState, toCreateOptions } from './mapping.js';

const palworldSpec: ComputeSpec = {
  name: 'palworld',
  image: 'thijsvanloef/palworld-server-docker:latest',
  platform: 'linux/amd64',
  env: { ADMIN_PASSWORD: 'secret', COMMUNITY: 'false' },
  ports: [
    { port: 8211, protocol: 'udp' },
    { port: 25575, protocol: 'tcp', hostPort: 25575 },
  ],
  volumes: [{ name: 'palworld-saves', mountPath: '/palworld' }],
};

const inspect = (state: Partial<InspectLike['State']> & { Status: string }): InspectLike => ({ State: state });

describe('toCreateOptions', () => {
  it('maps name, image and env (KEY=value)', () => {
    const config = toCreateOptions(palworldSpec);
    expect(config.name).toBe('palworld');
    expect(config.Image).toBe('thijsvanloef/palworld-server-docker:latest');
    expect(config.Env).toEqual(['ADMIN_PASSWORD=secret', 'COMMUNITY=false']);
  });

  it('exposes ports and binds host ports (defaulting hostPort to the port)', () => {
    const config = toCreateOptions(palworldSpec);
    expect(config.ExposedPorts).toEqual({ '8211/udp': {}, '25575/tcp': {} });
    expect(config.HostConfig.PortBindings).toEqual({
      '8211/udp': [{ HostPort: '8211' }], // hostPort omitted -> defaults to the port
      '25575/tcp': [{ HostPort: '25575' }],
    });
  });

  it('maps volumes to named-volume mounts', () => {
    expect(toCreateOptions(palworldSpec).HostConfig.Mounts).toEqual([
      { Type: 'volume', Source: 'palworld-saves', Target: '/palworld' },
    ]);
  });

  it('includes platform only when set', () => {
    expect(toCreateOptions(palworldSpec).platform).toBe('linux/amd64');
    const noPlatform: ComputeSpec = { name: 'x', image: 'i', env: {}, ports: [], volumes: [] };
    expect('platform' in toCreateOptions(noPlatform)).toBe(false);
  });

  it('labels the primary port (ports[0]) only when the spec has ports', () => {
    expect(toCreateOptions(palworldSpec).Labels).toEqual({ [PRIMARY_PORT_LABEL]: '8211' });
    const noPorts: ComputeSpec = { name: 'x', image: 'i', env: {}, ports: [], volumes: [] };
    expect('Labels' in toCreateOptions(noPorts)).toBe(false);
  });
});

describe('primaryAddress', () => {
  const ports = {
    '25575/tcp': [{ HostPort: '25575' }],
    '8211/udp': [{ HostPort: '8211' }],
  };

  it('prefers the labeled primary port over the map order', () => {
    expect(primaryAddress({ [PRIMARY_PORT_LABEL]: '8211' }, ports)).toBe('localhost:8211');
  });

  it('falls back to the first published binding without a label (pre-label containers)', () => {
    expect(primaryAddress(undefined, ports)).toBe('localhost:25575');
    expect(primaryAddress({}, ports)).toBe('localhost:25575');
  });

  it('falls back when the labeled port has no published binding', () => {
    expect(primaryAddress({ [PRIMARY_PORT_LABEL]: '9999' }, ports)).toBe('localhost:25575');
  });

  it('skips unpublished entries and returns undefined when nothing is published', () => {
    expect(primaryAddress(undefined, { '8211/udp': null, '25575/tcp': [] })).toBeUndefined();
    expect(primaryAddress({ [PRIMARY_PORT_LABEL]: '8211' }, {})).toBeUndefined();
  });
});

describe('toComputeState', () => {
  it('running maps to Running with mapped health', () => {
    expect(toComputeState(inspect({ Status: 'running', Health: { Status: 'healthy' } }))).toEqual({ tag: 'Running', health: 'healthy' });
    expect(toComputeState(inspect({ Status: 'running', Health: { Status: 'starting' } }))).toEqual({ tag: 'Running', health: 'starting' });
    expect(toComputeState(inspect({ Status: 'running', Health: { Status: 'unhealthy' } }))).toEqual({ tag: 'Running', health: 'unhealthy' });
  });

  it('running without a healthcheck is treated as healthy', () => {
    expect(toComputeState(inspect({ Status: 'running' }))).toEqual({ tag: 'Running', health: 'healthy' });
  });

  it('attaches the address to Running when one is provided', () => {
    expect(toComputeState(inspect({ Status: 'running' }), 'localhost:8211')).toEqual({
      tag: 'Running',
      health: 'healthy',
      address: 'localhost:8211',
    });
  });

  it('created / paused / removing map to Stopped', () => {
    for (const Status of ['created', 'paused', 'removing']) {
      expect(toComputeState(inspect({ Status }))).toEqual({ tag: 'Stopped' });
    }
  });

  it('restarting maps to Starting', () => {
    expect(toComputeState(inspect({ Status: 'restarting' }))).toEqual({ tag: 'Starting' });
  });

  it('exited with code 0 is Stopped; a genuine failure code is Failed', () => {
    expect(toComputeState(inspect({ Status: 'exited', ExitCode: 0 }))).toEqual({ tag: 'Stopped' });
    expect(toComputeState(inspect({ Status: 'exited' }))).toEqual({ tag: 'Stopped' });
    expect(toComputeState(inspect({ Status: 'exited', ExitCode: 1, Error: 'boom' }))).toEqual({ tag: 'Failed', reason: 'boom' });
  });

  it('never reports an empty Failed reason (docker leaves Error as "")', () => {
    expect(toComputeState(inspect({ Status: 'exited', ExitCode: 2, Error: '' }))).toEqual({
      tag: 'Failed',
      reason: 'exited with code 2',
    });
  });

  it('exited by SIGKILL/SIGTERM is Stopped (a deliberate powerOff), except when OOM-killed', () => {
    expect(toComputeState(inspect({ Status: 'exited', ExitCode: 137 }))).toEqual({ tag: 'Stopped' });
    expect(toComputeState(inspect({ Status: 'exited', ExitCode: 143 }))).toEqual({ tag: 'Stopped' });
    expect(toComputeState(inspect({ Status: 'exited', ExitCode: 137, OOMKilled: true }))).toEqual({
      tag: 'Failed',
      reason: 'killed: out of memory',
    });
  });

  it('dead and unknown statuses map to Failed', () => {
    expect(toComputeState(inspect({ Status: 'dead' }))).toEqual({ tag: 'Failed', reason: 'container is dead' });
    expect(toComputeState(inspect({ Status: 'weird' }))).toEqual({ tag: 'Failed', reason: "unknown docker status 'weird'" });
  });
});
