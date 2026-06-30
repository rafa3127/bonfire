// FakeHeartbeat — in-memory HeartbeatReader + HeartbeatPublisher. `publish` stamps `publishedAt` from an
// injectable clock (so freshness is deterministic in tests); `read` returns the latest record or null.
// Records calls so tests can assert the agent actually published.

import type { Heartbeat, HeartbeatPublisher, HeartbeatReader, HeartbeatRecord } from '@bonfire/heartbeat';

export interface FakeHeartbeatOptions {
  // Time source for `publishedAt`. Defaults to wall-clock; pass a stub to control freshness in tests.
  clock?: () => Date;
}

export class FakeHeartbeat implements HeartbeatReader, HeartbeatPublisher {
  private readonly store = new Map<string, HeartbeatRecord>();
  private readonly clock: () => Date;

  readonly calls: { publish: string[]; read: string[] } = { publish: [], read: [] };

  constructor(opts: FakeHeartbeatOptions = {}) {
    this.clock = opts.clock ?? (() => new Date());
  }

  async publish(id: string, heartbeat: Heartbeat): Promise<void> {
    this.calls.publish.push(id);
    this.store.set(id, { heartbeat, publishedAt: this.clock() });
  }

  async read(id: string): Promise<HeartbeatRecord | null> {
    this.calls.read.push(id);
    return this.store.get(id) ?? null;
  }
}
