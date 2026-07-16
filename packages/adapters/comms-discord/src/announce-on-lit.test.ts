import { describe, expect, it } from 'vitest';
import type { CommunicationPort, DomainNotification, InboundCommand } from '@bonfire/core';
import { AnnounceOnLit } from './announce-on-lit.js';

const LIT: DomainNotification = { tag: 'StateChanged', from: 'Kindling', to: 'Lit' };

// A recording inner port: captures every delegated notify and yields a fixed command stream.
function fakeInner(): { port: CommunicationPort; notified: DomainNotification[] } {
  const notified: DomainNotification[] = [];
  const port: CommunicationPort = {
    notify: async (n) => void notified.push(n),
    async *receiveCommands(): AsyncIterable<InboundCommand> {
      yield { tag: 'Status' };
    },
  };
  return { port, notified };
}

function harness(overrides?: { post?: (content: string) => Promise<void>; joinAddress?: () => Promise<string> }) {
  const { port: inner, notified } = fakeInner();
  const posts: string[] = [];
  const comms = new AnnounceOnLit(inner, {
    post: overrides?.post ?? (async (content) => void posts.push(content)),
    joinAddress: overrides?.joinAddress ?? (() => Promise.resolve('34.0.0.1:8211')),
  });
  return { comms, notified, posts };
}

describe('AnnounceOnLit', () => {
  it('announces the resolved join address on the first Kindling -> Lit, after delegating the notify', async () => {
    const { comms, notified, posts } = harness();
    await comms.notify(LIT);
    expect(notified).toEqual([LIT]); // the inner port still sees the state change
    expect(posts).toEqual(['🔥 The bonfire is ready — join at `34.0.0.1:8211`!']);
  });

  it('announces only once per process (one VM boot = one ready)', async () => {
    const { comms, posts } = harness();
    await comms.notify(LIT);
    await comms.notify({ tag: 'StateChanged', from: 'Lit', to: 'Embers' });
    await comms.notify(LIT); // e.g. an in-process re-kindle: not a fresh boot, stays silent
    expect(posts).toHaveLength(1);
  });

  it('delegates but stays silent on notifications that are not the Kindling -> Lit transition', async () => {
    const { comms, notified, posts } = harness();
    await comms.notify({ tag: 'PlayersUpdate', count: 3 }); // not a StateChanged
    await comms.notify({ tag: 'StateChanged', from: 'Dark', to: 'Kindling' }); // wrong `from`
    await comms.notify({ tag: 'StateChanged', from: 'Kindling', to: 'Dark' }); // wrong `to` (kindle timeout)
    expect(notified).toHaveLength(3);
    expect(posts).toEqual([]);
  });

  it('swallows a post failure and does not retry on a later Lit (one attempt only)', async () => {
    let postCalls = 0;
    const { comms, notified, posts } = harness({
      post: () => {
        postCalls += 1;
        return Promise.reject(new Error('webhook down'));
      },
    });
    await expect(comms.notify(LIT)).resolves.toBeUndefined(); // the notify itself must not break
    await comms.notify(LIT);
    expect(postCalls).toBe(1);
    expect(posts).toEqual([]);
    expect(notified).toHaveLength(2);
  });

  it('swallows a joinAddress failure (metadata unreachable) without posting', async () => {
    const { comms, posts } = harness({ joinAddress: () => Promise.reject(new Error('no metadata')) });
    await expect(comms.notify(LIT)).resolves.toBeUndefined();
    expect(posts).toEqual([]);
  });

  it('passes receiveCommands through to the inner port', async () => {
    const { comms } = harness();
    const received: InboundCommand[] = [];
    for await (const command of comms.receiveCommands()) received.push(command);
    expect(received).toEqual([{ tag: 'Status' }]);
  });
});
