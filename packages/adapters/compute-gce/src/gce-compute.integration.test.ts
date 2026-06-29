// Integration: runs the shared ComputePort contract against a REAL GceCompute. Run with
// `pnpm test:integration`.
//
// WARNING: this CREATES A BILLABLE VM (and a persistent disk) in your project and tears it down per
// test. It is slower than the Docker contract (provisioning takes ~a minute). Only run deliberately.
//
// Prerequisites:
//   1. Compute Engine API enabled + Application Default Credentials (gcloud auth application-default login).
//   2. Export the target project and zone:
//        BONFIRE_GCE_PROJECT=<project>  BONFIRE_GCE_ZONE=<zone, e.g. us-east1-b>
//
// Uses a lightweight long-running image (nginx) with a published port so the address assertion runs;
// the contract only exercises the instance lifecycle (provision/powerOn/powerOff/getState/destroy).

import { DisksClient, InstancesClient } from '@google-cloud/compute';
import type { ComputeSpec } from '@bonfire/core';
import { computeContract } from '@bonfire/test-support';
import { describe, it } from 'vitest';
import { GceCompute } from './gce-compute.js';

const project = process.env['BONFIRE_GCE_PROJECT'];
const zone = process.env['BONFIRE_GCE_ZONE'] ?? 'us-east1-b';

if (project !== undefined && project !== '') {
  const NAME = 'bonfire-contract-gce';
  const instances = new InstancesClient();
  const disks = new DisksClient();

  const spec: ComputeSpec = {
    name: NAME,
    image: 'nginx:alpine',
    env: {},
    ports: [{ port: 80, protocol: 'tcp' }],
    volumes: [{ name: 'data', mountPath: '/data' }],
  };

  const removeIfExists = async (): Promise<void> => {
    try {
      const [op] = await instances.delete({ project, zone, instance: NAME });
      await op.promise();
    } catch {
      // already gone
    }
    try {
      await disks.delete({ project, zone, disk: `${NAME}-data` });
    } catch {
      // already gone
    }
  };

  computeContract('GceCompute', () => new GceCompute({ project, zone, instances, disks }), {
    spec,
    afterEach: removeIfExists,
    // Increment 1 ships exportState/importState as not-implemented stubs; the ephemeral-reader
    // persistence lands in ADR 0008 increment 2. Opt out of the round-trip until then.
    supportsPersistence: false,
  });
} else {
  describe.skip('ComputePort contract — GceCompute (live)', () => {
    it('set BONFIRE_GCE_PROJECT (and configure ADC) to run this', () => {
      // intentionally skipped: no project configured
    });
  });
}
