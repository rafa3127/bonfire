// Reusable heartbeat port contract. The SAME battery runs against FakeHeartbeat (unit) and the real
// GcsHeartbeat (integration), so publish→read stays honest across transports. `makeSubject` returns a
// fresh, empty store each call. Subjects must implement BOTH halves of the port (publisher + reader).
//
// Freshness ORDERING (publishedAt advancing across publishes) is deliberately not asserted here: a real
// store stamps wall-clock time at second/ms resolution, which is awkward to assert without flakiness.
// The contract guarantees `publishedAt` exists and content round-trips; the watchdog unit-tests the
// staleness decision with injected times, where it actually matters.

import { afterEach, describe, expect, it } from 'vitest';
import type { Heartbeat, HeartbeatPublisher, HeartbeatReader } from '@bonfire/heartbeat';

export type HeartbeatSubject = HeartbeatReader & HeartbeatPublisher;

export interface HeartbeatContractOptions {
  afterEach?: () => Promise<void> | void;
}

export function heartbeatContract(
  name: string,
  makeSubject: () => HeartbeatSubject | Promise<HeartbeatSubject>,
  opts: HeartbeatContractOptions = {},
): void {
  const beat = (over: Partial<Heartbeat> = {}): Heartbeat => ({
    online: true,
    address: '1.2.3.4:8211',
    players: [{ name: 'Ash' }],
    ...over,
  });

  describe(`Heartbeat port contract — ${name}`, () => {
    const cleanup = opts.afterEach;
    if (cleanup) afterEach(cleanup);

    it('read of a never-published id is null', async () => {
      const hb = await makeSubject();
      expect(await hb.read('ghost')).toBeNull();
    });

    it('publish then read round-trips the content with a freshness stamp', async () => {
      const hb = await makeSubject();
      await hb.publish('world', beat());
      const rec = await hb.read('world');
      expect(rec).not.toBeNull();
      expect(rec?.heartbeat).toEqual(beat());
      expect(rec?.publishedAt).toBeInstanceOf(Date);
    });

    it('publish overwrites — the latest content wins', async () => {
      const hb = await makeSubject();
      await hb.publish('world', beat({ online: true, players: [{ name: 'a' }] }));
      await hb.publish('world', beat({ online: false, players: [] }));
      const rec = await hb.read('world');
      expect(rec?.heartbeat.online).toBe(false);
      expect(rec?.heartbeat.players).toEqual([]);
    });

    it('round-trips an offline heartbeat (no address)', async () => {
      const hb = await makeSubject();
      const offline: Heartbeat = { online: false, players: [] };
      await hb.publish('world', offline);
      expect((await hb.read('world'))?.heartbeat).toEqual(offline);
    });
  });
}
