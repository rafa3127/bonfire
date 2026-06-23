// GcsArchive — ArchivePort backed by a Google Cloud Storage bucket (the cloud cold tier). One object
// per archive id, under an optional name prefix. Real cloud I/O (no substitutable collaborator worth
// faking), so it is verified by the shared archiveContract as an env-gated integration test against a
// real bucket, not by the unit gate. Mirrors LocalArchive, swapping the filesystem for a bucket.

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Storage } from '@google-cloud/storage';
import type { Bucket, File } from '@google-cloud/storage';
import type { ArchiveHandle, ArchivePort, StateBlob } from '@bonfire/core';

export interface GcsArchiveOptions {
  prefix?: string; // object-name prefix for namespacing (e.g. 'archives/'); default none
  storage?: Storage; // injectable for tests / custom auth; defaults to a client using ADC
}

export class GcsArchive implements ArchivePort {
  private readonly bucket: Bucket;
  private readonly prefix: string;

  constructor(bucketName: string, opts: GcsArchiveOptions = {}) {
    this.bucket = (opts.storage ?? new Storage()).bucket(bucketName);
    this.prefix = opts.prefix ?? '';
  }

  async save(id: string, data: StateBlob): Promise<ArchiveHandle> {
    await pipeline(Readable.from(data), this.file(id).createWriteStream());
    return { id };
  }

  async load(id: string): Promise<StateBlob> {
    const file = this.file(id);
    const [exists] = await file.exists();
    if (!exists) throw new Error(`GcsArchive: archive '${id}' not found`); // reject a missing id eagerly
    return file.createReadStream();
  }

  async exists(id: string): Promise<boolean> {
    const [exists] = await this.file(id).exists();
    return exists;
  }

  async remove(id: string): Promise<void> {
    await this.file(id).delete({ ignoreNotFound: true }); // idempotent: no throw if absent
  }

  // encodeURIComponent keeps the id a single, safe object name (mirrors LocalArchive's traversal-safety).
  private file(id: string): File {
    return this.bucket.file(`${this.prefix}${encodeURIComponent(id)}`);
  }
}
