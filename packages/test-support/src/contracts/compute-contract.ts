// Reusable ComputePort contract. The SAME battery runs against FakeCompute (unit) and the real
// DockerCompute (integration), so the abstraction stays honest. `makeSubject` returns a fresh,
// un-provisioned port each call.

import { afterEach, describe, expect, it } from 'vitest';
import type { ComputePort, ComputeSpec } from '@bonfire/core';

const defaultSpec: ComputeSpec = { name: 'contract', image: 'img:latest', env: {}, ports: [], volumes: [] };

export interface ComputeContractOptions {
  // Spec to provision with. The default uses a placeholder image (fine for fakes); a real adapter
  // must pass a real, long-running image.
  spec?: ComputeSpec;
  // Per-test cleanup (e.g. remove the real container) so each test starts from a clean slate.
  afterEach?: () => Promise<void> | void;
}

export function computeContract(
  name: string,
  makeSubject: () => ComputePort | Promise<ComputePort>,
  opts: ComputeContractOptions = {},
): void {
  const spec = opts.spec ?? defaultSpec;
  describe(`ComputePort contract — ${name}`, () => {
    const cleanup = opts.afterEach;
    if (cleanup) afterEach(cleanup);

    it('provision yields a usable handle and a non-Absent state', async () => {
      const compute = await makeSubject();
      const handle = await compute.provision(spec);
      expect(handle.id).toBeTruthy();
      expect((await compute.getState(handle)).tag).not.toBe('Absent');
    });

    it('powerOn brings the resource to Running', async () => {
      const compute = await makeSubject();
      const handle = await compute.provision(spec);
      await compute.powerOn(handle);
      expect((await compute.getState(handle)).tag).toBe('Running');
    });

    it('powerOff leaves the resource not Running', async () => {
      const compute = await makeSubject();
      const handle = await compute.provision(spec);
      await compute.powerOn(handle);
      await compute.powerOff(handle);
      expect((await compute.getState(handle)).tag).not.toBe('Running');
    });

    it('surfaces an address on Running when the spec publishes a port (ADR 0008)', async () => {
      if (spec.ports.length === 0) return; // no published port -> no address to surface
      const compute = await makeSubject();
      const handle = await compute.provision(spec);
      await compute.powerOn(handle);
      const state = await compute.getState(handle);
      expect(state.tag).toBe('Running');
      if (state.tag === 'Running') expect(typeof state.address).toBe('string');
    });

    it('destroy removes the resource (getState -> Absent)', async () => {
      const compute = await makeSubject();
      const handle = await compute.provision(spec);
      await compute.destroy(handle);
      expect((await compute.getState(handle)).tag).toBe('Absent');
    });
  });
}
