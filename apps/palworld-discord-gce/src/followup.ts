// The deferred reply's outcome: PATCH the interaction's @original message through its token (ADR 0014
// D3). This is the webhook-host equivalent of the gateway's editReply — and it needs NO bot token: the
// interaction token itself authorizes the edit. HTTP client injectable (the adapter's HttpClient
// shape), default global fetch.

import type { HttpClient } from '@bonfire/comms-discord';

const API = 'https://discord.com/api/v10';

export function editOriginal(appId: string, http: HttpClient = defaultHttp): (token: string, content: string) => Promise<void> {
  return async (token, content) => {
    const res = await http(`${API}/webhooks/${appId}/${token}/messages/@original`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    });
    // Surface a failed edit: the operator would otherwise stare at "thinking…" forever.
    if (!res.ok) throw new Error(`discord-gce: @original PATCH failed: ${res.status}`);
  };
}

/* v8 ignore start */
const defaultHttp: HttpClient = async (url, init) => {
  const res = await fetch(url, init);
  return { ok: res.ok, status: res.status };
};
/* v8 ignore stop */
