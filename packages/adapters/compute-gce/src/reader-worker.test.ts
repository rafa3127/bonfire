import { describe, expect, it } from 'vitest';
import { buildReaderStartupScript, buildExportCommand, buildImportCommand } from './reader-worker.js';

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

describe('buildExportCommand (GCE reader worker)', () => {
  it('waits for the mount, then tars the CONTENTS at the tar root, uncompressed', () => {
    const c = buildExportCommand('/mnt/disks/data');
    expect(c).toContain('mountpoint -q /mnt/disks/data'); // wait for the startup-script mount first
    expect(c).toContain('tar cf - -C /mnt/disks/data .'); // `-C <mnt> .` -> contents at root (ADR 0021)
    expect(c).not.toContain('czf'); // uncompressed: gzip's timestamp would break the byte-exact round-trip
  });
});

describe('buildImportCommand (GCE reader worker)', () => {
  it('extracts onto the disk after the mount is ready', () => {
    const c = buildImportCommand('/mnt/disks/data');
    expect(c).toContain('mountpoint -q /mnt/disks/data');
    expect(c).toContain('tar xf - -C /mnt/disks/data');
  });

  it('un-nests a lone wrapper directory but ignores lost+found (ADR 0021)', () => {
    const c = buildImportCommand('/mnt/disks/data');
    // Count the top-level entries excluding ext4's lost+found; act only on a SOLE directory.
    expect(c).toContain('grep -vFx lost+found');
    expect(c).toContain('grep -c .'); // exactly one entry...
    expect(c).toContain('[ -d "$rest" ]'); // ...and it is a directory
    // Flatten by moving the wrapper's contents up (tar|tar preserves ownership/modes/dotfiles), then rmdir.
    expect(c).toContain('tar cf - . | tar -C /mnt/disks/data -xf -');
    expect(c).toContain("rm -rf '$rest'");
  });
});
