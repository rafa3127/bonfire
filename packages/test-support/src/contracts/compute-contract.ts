// Reusable ComputePort contract. The SAME battery runs against FakeCompute (unit) and the real
// DockerCompute (integration), so the abstraction stays honest. `makeSubject` returns a fresh,
// un-provisioned port each call.

import { describe, expect, it } from 'vitest';
import type { ComputePort, ComputeSpec } from '@bonfire/core';

const spec: ComputeSpec = { name: 'contract', image: 'img:latest', env: {}, ports: [], volumes: [] };

export function computeContract(
  name: string,
  makeSubject: () => ComputePort | Promise<ComputePort>,
): void {
  describe(`ComputePort contract — ${name}`, () => {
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
  });
}
