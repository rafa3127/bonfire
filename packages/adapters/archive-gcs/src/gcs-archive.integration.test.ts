// Integration: runs the shared ArchivePort contract against a REAL GcsArchive (a live GCS bucket).
// Run with `pnpm test:integration`.
//
// Prerequisites:
//   1. A GCS bucket you can write to, e.g. created with
//      `gcloud storage buckets create gs://<name> --location=<region>`.
//   2. Application Default Credentials:  gcloud auth application-default login
//      (the Node client uses ADC, which is separate from the gcloud CLI login).
//   3. Export the bucket name:  BONFIRE_GCS_BUCKET=<name>
//
// Each subject gets a unique object-name prefix so runs never collide; the prefix is deleted afterEach.

import { Storage } from '@google-cloud/storage';
import { archiveContract } from '@bonfire/test-support';
import { describe, it } from 'vitest';
import { GcsArchive } from './gcs-archive.js';

const bucket = process.env['BONFIRE_GCS_BUCKET'];

if (bucket !== undefined && bucket !== '') {
  const storage = new Storage();
  const prefixes: string[] = [];
  let seq = 0;

  archiveContract(
    'GcsArchive (live GCS)',
    () => {
      seq += 1;
      const prefix = `bonfire-contract/${process.pid}-${seq}/`;
      prefixes.push(prefix);
      return new GcsArchive(bucket, { storage, prefix });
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
  describe.skip('ArchivePort contract — GcsArchive (live)', () => {
    it('set BONFIRE_GCS_BUCKET (and configure ADC) to run this', () => {
      // intentionally skipped: no bucket configured
    });
  });
}
