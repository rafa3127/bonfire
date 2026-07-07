// Integration: GceInstanceLister against REAL GCE. Run with `pnpm test:integration`.
//
// WARNING: this CREATES A BILLABLE VM (and a persistent disk) in your project and tears it down at the
// end. Only run deliberately.
//
// Prerequisites (same as the compute contract):
//   1. Compute Engine API enabled + Application Default Credentials.
//   2. BONFIRE_GCE_PROJECT=<project>  BONFIRE_GCE_ZONE=<zone>
//
// Drives the instance through the lister's three observable phases via GceCompute (the same adapter
// the watchdog composes): provisioned+running -> stopped (with a stop timestamp) -> destroyed (gone).
// Uses a cheap e2-micro running nginx — the sweep only reads instance metadata, never the workload.

import { DisksClient, InstancesClient, ZoneOperationsClient } from '@google-cloud/compute';
import type { ComputeSpec } from '@bonfire/core';
import type { ServerInstance } from '@bonfire/watchdog';
import { afterAll, describe, expect, it } from 'vitest';
import { GceCompute } from './gce-compute.js';
import { GceInstanceLister } from './gce-instance-lister.js';

const project = process.env['BONFIRE_GCE_PROJECT'];
const zone = process.env['BONFIRE_GCE_ZONE'] ?? 'us-east1-b';

if (project !== undefined && project !== '') {
  const NAME = 'bonfire-lister-gce';
  const instances = new InstancesClient();
  const disks = new DisksClient();
  const zoneOps = new ZoneOperationsClient();

  const compute = new GceCompute({ project, zone, machineType: 'e2-micro', instances, disks, zoneOperations: zoneOps });
  const lister = new GceInstanceLister({ project, zone, instances });

  const spec: ComputeSpec = { name: NAME, image: 'nginx:alpine', env: {}, ports: [], volumes: [] };

  const find = async (): Promise<ServerInstance | undefined> =>
    (await lister.list()).find((s) => s.name === NAME);

  afterAll(async () => {
    await compute.destroy({ id: NAME }); // idempotent; also removes the data disk
  });

  describe('GceInstanceLister (real GCE)', () => {
    it('sees the lifecycle: running -> stopped with a stop time -> gone', async () => {
      await compute.provision(spec);
      expect(await find()).toEqual({ name: NAME, state: 'running' });

      await compute.powerOff({ id: NAME });
      const stopped = await find();
      expect(stopped?.state).toBe('stopped');
      expect(stopped?.stoppedAt).toBeInstanceOf(Date);

      await compute.destroy({ id: NAME });
      expect(await find()).toBeUndefined();
    });
  });
} else {
  describe.skip('GceInstanceLister (live)', () => {
    it('set BONFIRE_GCE_PROJECT (and configure ADC) to run this', () => {
      // intentionally skipped: no project configured
    });
  });
}
