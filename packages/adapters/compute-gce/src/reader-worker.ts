// Pure builder for the ephemeral reader worker's startup script (ADR 0009). The worker is a short-lived
// e2-micro VM with the server's data disk attached; its startup script mounts that disk so the adapter
// can stream a tar in/out over SSH. No SDK import → 100% unit-testable + in the coverage gate.
//
//   - export: the disk already holds an ext4 filesystem (the world), so mount it READ-ONLY and never
//             format it.
//   - import: the freshly provisioned data disk is empty/unformatted, so format-if-needed (the server's
//             own startup script later sees the filesystem via blkid and skips mkfs) then mount RW so
//             the tar can be extracted into it.

export interface ReaderScriptOptions {
  deviceName: string; // attached disk deviceName -> /dev/disk/by-id/google-<deviceName>
  mountPath: string; // where to mount it on the worker
  mode: 'export' | 'import';
}

export function buildReaderStartupScript(opts: ReaderScriptOptions): string {
  const lines = [
    '#!/bin/bash',
    'set -euo pipefail',
    `DISK=/dev/disk/by-id/google-${opts.deviceName}`,
    `MNT=${opts.mountPath}`,
    'mkdir -p "$MNT"',
  ];
  if (opts.mode === 'export') {
    lines.push('mount -o ro "$DISK" "$MNT"'); // read-only: never mutate the world being archived
  } else {
    lines.push('if ! blkid "$DISK" >/dev/null 2>&1; then mkfs.ext4 -F "$DISK"; fi');
    lines.push('mount -o discard,defaults "$DISK" "$MNT"');
  }
  return lines.join('\n');
}
