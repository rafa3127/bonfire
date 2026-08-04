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

// The SSH command that streams the archive tar OUT of the mounted disk (GceCompute.exportState). Waits
// for the reader's startup script to finish mounting, then tars the mount's CONTENTS to stdout —
// `-C <mnt> .`, so entries sit at the tar root with no wrapper directory (the canonical layout, ADR
// 0021). Uncompressed (`cf`, not `czf`): gzip stamps a timestamp that would break the byte-exact
// round-trip (ADR 0009).
export function buildExportCommand(mountPath: string): string {
  return `until mountpoint -q ${mountPath}; do sleep 1; done; sudo tar cf - -C ${mountPath} .`;
}

// The SSH command that streams an archive tar INTO the mounted disk (GceCompute.importState), then
// UN-NESTS a lone wrapper directory (ADR 0021). A DockerCompute-origin archive (the ADR 0019 pre-seeded
// onboarding path) wraps the whole install under one top-level dir named after the container's mount,
// whereas GceCompute's own archives place the contents at the disk root. A game install always has many
// top-level entries, so a SOLE directory (ignoring ext4's lost+found) can only be that wrapper — flatten
// it so the on-disk layout is identical no matter which adapter produced the archive. A GCE-origin
// archive (many root entries) is left untouched. `tar | tar` moves the contents (not `mv`) to carry
// ownership, modes and dotfiles verbatim, then the emptied wrapper is removed.
export function buildImportCommand(mountPath: string): string {
  return [
    `until mountpoint -q ${mountPath}; do sleep 1; done`,
    `sudo tar xf - -C ${mountPath}`,
    `cd ${mountPath}`,
    `rest=$(ls -A | grep -vFx lost+found)`,
    `if [ "$(printf '%s' "$rest" | grep -c .)" -eq 1 ] && [ -d "$rest" ]; then ` +
      `sudo sh -c "cd '$rest' && tar cf - . | tar -C ${mountPath} -xf - && cd ${mountPath} && rm -rf '$rest'"; fi`,
  ].join('; ');
}
