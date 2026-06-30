// GcsHeartbeat — the heartbeat port (reader + publisher) backed by a GCS bucket. One small JSON object
// per server id, under a name prefix. The in-VM agent publishes each poll; the watchdog and the Discord
// front door read. Real cloud I/O (no substitutable collaborator worth faking), so it is verified by the
// shared heartbeatContract as an env-gated integration test against a live bucket, not by the unit gate.
//
// Freshness (HeartbeatRecord.publishedAt) is the object's server-side update time, NOT a field in the
// payload (ADR 0013 D5): server-authoritative, independent of the publishing VM's clock.

import { Storage } from '@google-cloud/storage';
import type { Bucket, File } from '@google-cloud/storage';
import type { Heartbeat, HeartbeatPublisher, HeartbeatReader, HeartbeatRecord } from '@bonfire/heartbeat';

export interface GcsHeartbeatOptions {
  prefix?: string; // object-name prefix for namespacing; default 'heartbeats/'
  storage?: Storage; // injectable for tests / custom auth; defaults to a client using ADC
}

// The GCS client throws an ApiError carrying an HTTP `code`; 404 means the object does not exist.
interface GcsApiError {
  code?: number;
}

export class GcsHeartbeat implements HeartbeatReader, HeartbeatPublisher {
  private readonly bucket: Bucket;
  private readonly prefix: string;

  constructor(bucketName: string, opts: GcsHeartbeatOptions = {}) {
    this.bucket = (opts.storage ?? new Storage()).bucket(bucketName);
    this.prefix = opts.prefix ?? 'heartbeats/';
  }

  async publish(id: string, heartbeat: Heartbeat): Promise<void> {
    // Small JSON; a non-resumable upload avoids the resumable-session round-trip. Each publish
    // overwrites the previous object for this id (a new live generation).
    await this.file(id).save(JSON.stringify(heartbeat), {
      contentType: 'application/json',
      resumable: false,
    });
  }

  async read(id: string): Promise<HeartbeatRecord | null> {
    const file = this.file(id);
    try {
      const [meta] = await file.getMetadata();
      const [buf] = await file.download();
      const heartbeat = JSON.parse(buf.toString('utf8')) as Heartbeat;
      return { heartbeat, publishedAt: new Date(meta.updated ?? '') };
    } catch (err) {
      if ((err as GcsApiError).code === 404) return null; // never published (or removed) -> null
      throw err;
    }
  }

  // encodeURIComponent keeps the id a single, safe object name (mirrors GcsArchive).
  private file(id: string): File {
    return this.bucket.file(`${this.prefix}${encodeURIComponent(id)}`);
  }
}
