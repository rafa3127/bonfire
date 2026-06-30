// Integration: runs the shared heartbeat port contract against a REAL GcsHeartbeat (a live GCS bucket).
// Run with `pnpm test:integration`.
//
// Prerequisites:
//   1. A GCS bucket you can write to (the heartbeat store), e.g.
//      `gcloud storage buckets create gs://<name> --location=<region>`.
//   2. Application Default Credentials:  gcloud auth application-default login
//   3. Export the bucket name:  BONFIRE_HEARTBEAT_BUCKET=<name>
//      (falls back to BONFIRE_GCS_BUCKET so a single bucket can serve both in a smoke run.)
//
// Each subject gets a unique object-name prefix so runs never collide; the prefix is deleted afterEach.

import { Storage } from '@google-cloud/storage';
import { heartbeatContract } from '@bonfire/test-support';
import { describe, it } from 'vitest';
import { GcsHeartbeat } from './gcs-heartbeat.js';

const bucket = process.env['BONFIRE_HEARTBEAT_BUCKET'] ?? process.env['BONFIRE_GCS_BUCKET'];

if (bucket !== undefined && bucket !== '') {
  const storage = new Storage();
  const prefixes: string[] = [];
  let seq = 0;

  heartbeatContract(
    'GcsHeartbeat (live GCS)',
    () => {
      seq += 1;
      const prefix = `bonfire-heartbeat-contract/${process.pid}-${seq}/`;
      prefixes.push(prefix);
      return new GcsHeartbeat(bucket, { storage, prefix });
    },
    {
      afterEach: async () => {
        for (const prefix of prefixes) {
          await storage.bucket(bucket).deleteFiles({ prefix, force: true });
        }
        prefixes.length = 0;
      },
    },
  );
} else {
  describe.skip('Heartbeat port contract — GcsHeartbeat (live)', () => {
    it('set BONFIRE_HEARTBEAT_BUCKET (and configure ADC) to run this', () => {
      // intentionally skipped: no bucket configured
    });
  });
}
