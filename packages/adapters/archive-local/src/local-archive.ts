// LocalArchive — ArchivePort backed by the local filesystem. One file per archive id under a base
// directory. Real I/O, but fast and deterministic (a temp dir in tests), so it is unit-tested via the
// shared archiveContract. Serves dev + the migration target "restore a cloud save back to local".

import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ArchiveHandle, ArchivePort, StateBlob } from '@bonfire/core';

export class LocalArchive implements ArchivePort {
  constructor(private readonly dir: string) {}

  async save(id: string, data: StateBlob): Promise<ArchiveHandle> {
    await mkdir(this.dir, { recursive: true });
    await pipeline(Readable.from(data), createWriteStream(this.pathFor(id)));
    return { id };
  }

  async load(id: string): Promise<StateBlob> {
    await access(this.pathFor(id)); // reject (ENOENT) if the archive is missing
    return createReadStream(this.pathFor(id));
  }

  async exists(id: string): Promise<boolean> {
    try {
      await access(this.pathFor(id));
      return true;
    } catch {
      return false;
    }
  }

  async remove(id: string): Promise<void> {
    await rm(this.pathFor(id), { force: true }); // idempotent: no throw if absent
  }

  // encodeURIComponent keeps the id to a single, traversal-safe filename ('/' -> %2F).
  private pathFor(id: string): string {
    return join(this.dir, encodeURIComponent(id));
  }
}
