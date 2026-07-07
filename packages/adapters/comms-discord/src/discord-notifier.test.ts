import { describe, expect, it } from 'vitest';
import type { DomainNotification } from '@bonfire/core';
import { DiscordNotifier, type HttpInit, type HttpResponse } from './discord-notifier.js';

const WEBHOOK = 'https://discord.com/api/webhooks/123/abc';

function recordingHttp(response: HttpResponse = { ok: true, status: 204 }) {
  const calls: { url: string; init?: HttpInit }[] = [];
  const http = (url: string, init?: HttpInit): Promise<HttpResponse> => {
    calls.push({ url, init });
    return Promise.resolve(response);
  };
  return { http, calls };
}

describe('DiscordNotifier', () => {
  it('POSTs the formatted notification as JSON content to the webhook URL', async () => {
    const { http, calls } = recordingHttp();
    await new DiscordNotifier({ webhookUrl: WEBHOOK, http }).notify({ tag: 'PlayersUpdate', count: 3 });

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(WEBHOOK);
    expect(call?.init?.method).toBe('POST');
    expect(call?.init?.headers).toMatchObject({ 'Content-Type': 'application/json' });
    expect(JSON.parse(call?.init?.body ?? '{}')).toEqual({ content: '🎮 Players online: 3' });
  });

  it('resolves for every notification variant', async () => {
    const { http } = recordingHttp();
    const notifier = new DiscordNotifier({ webhookUrl: WEBHOOK, http });
    const all: DomainNotification[] = [
      { tag: 'StateChanged', from: 'Dark', to: 'Kindling' },
      { tag: 'PlayersUpdate', count: 2 },
      { tag: 'GoingDark', reason: 'idle' },
      { tag: 'Error', message: 'boom' },
    ];
    for (const n of all) await expect(notifier.notify(n)).resolves.toBeUndefined();
  });

  it('posts raw app-level content verbatim (the D6 result flow)', async () => {
    const { http, calls } = recordingHttp();
    await new DiscordNotifier({ webhookUrl: WEBHOOK, http }).post('🔥 ready to join!');
    expect(JSON.parse(calls[0]?.init?.body ?? '{}')).toEqual({ content: '🔥 ready to join!' });
  });

  it('throws when the webhook POST fails', async () => {
    const { http } = recordingHttp({ ok: false, status: 404 });
    const notifier = new DiscordNotifier({ webhookUrl: WEBHOOK, http });
    await expect(notifier.notify({ tag: 'Error', message: 'x' })).rejects.toThrow(/404/);
  });
});
