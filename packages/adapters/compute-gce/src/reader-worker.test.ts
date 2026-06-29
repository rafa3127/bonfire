import { describe, expect, it } from 'vitest';
import { buildReaderStartupScript } from './reader-worker.js';

describe('buildReaderStartupScript (GCE reader worker)', () => {
  it('export mounts the data disk read-only and never formats it (the world lives there)', () => {
    const s = buildReaderStartupScript({ deviceName: 'bonfire-data', mountPath: '/mnt/data', mode: 'export' });
    expect(s).toContain('/dev/disk/by-id/google-bonfire-data');
    expect(s).toContain('/mnt/data');
    expect(s).toContain('mount -o ro');
    expect(s).not.toContain('mkfs'); // formatting the disk on export would destroy the save
  });

  it('import formats the fresh disk only if empty, then mounts it read-write to extract into', () => {
    const s = buildReaderStartupScript({ deviceName: 'bonfire-data', mountPath: '/mnt/data', mode: 'import' });
    expect(s).toContain('/dev/disk/by-id/google-bonfire-data');
    expect(s).toContain('/mnt/data');
    expect(s).toMatch(/blkid .* mkfs\.ext4/); // mkfs guarded by blkid: only when there is no filesystem
    expect(s).not.toContain('-o ro'); // must be writable to extract the tar into
  });
});
