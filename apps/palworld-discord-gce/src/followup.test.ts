import { describe, expect, it } from 'vitest';
import type { HttpClient, HttpInit } from '@bonfire/comms-discord';
import { editOriginal } from './followup.js';

describe('editOriginal', () => {
  it('PATCHes the interaction @original with the content', async () => {
    const calls: { url: string; init?: HttpInit }[] = [];
    const http: HttpClient = (url, init) => {
      calls.push({ url, ...(init !== undefined ? { init } : {}) });
      return Promise.resolve({ ok: true, status: 200 });
    };
    await editOriginal('app-1', http)('tok-1', 'done ✅');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://discord.com/api/v10/webhooks/app-1/tok-1/messages/@original');
    expect(calls[0]?.init?.method).toBe('PATCH');
    expect(JSON.parse(calls[0]?.init?.body ?? '')).toEqual({ content: 'done ✅' });
  });

  it('surfaces a failed PATCH (the operator must not stare at "thinking…" forever)', async () => {
    const http: HttpClient = () => Promise.resolve({ ok: false, status: 404 });
    await expect(editOriginal('app-1', http)('tok-1', 'x')).rejects.toThrow(/PATCH failed: 404/);
  });
});
