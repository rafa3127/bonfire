// DiscordNotifier — the outbound half of the Discord communicator (ADR 0012 D3). Posts a domain
// notification to a Discord channel webhook URL: a stateless, fire-and-forget POST with no bot
// connection or gateway session, so it is reusable by BOTH the external front door and the in-VM
// agent (whoever produces an event emits it). The HTTP client is injectable so all logic is
// unit-testable; the default uses global fetch and is exercised by integration, not unit.
//
// By design (ADR 0012 D-form) this implements only the outbound `notify` half of CommunicationPort:
// inbound for the cloud front door is a request/response handler, not the streaming receiveCommands.

import type { CommunicationPort, DomainNotification } from '@bonfire/core';
import { formatNotification } from './format.js';

export interface HttpInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  ok: boolean;
  status: number;
}

export type HttpClient = (url: string, init?: HttpInit) => Promise<HttpResponse>;

export interface DiscordNotifierOptions {
  webhookUrl: string; // a Discord channel webhook: https://discord.com/api/webhooks/{id}/{token}
  http?: HttpClient;
}

export class DiscordNotifier implements Pick<CommunicationPort, 'notify'> {
  private readonly webhookUrl: string;
  private readonly http: HttpClient;

  constructor(opts: DiscordNotifierOptions) {
    this.webhookUrl = opts.webhookUrl;
    // The `??` default is the global-fetch client — exercised by integration, not unit.
    /* v8 ignore next */
    this.http = opts.http ?? defaultHttp;
  }

  async notify(notification: DomainNotification): Promise<void> {
    await this.post(formatNotification(notification));
  }

  // Raw outbound primitive: post an already-formatted message to the channel webhook. `notify` is
  // this plus the domain formatter; hosts also use it directly for app-level announcements that are
  // not DomainNotifications (e.g. the "ready to join" message of the D6 result flow).
  async post(content: string): Promise<void> {
    const res = await this.http(this.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    });
    // A channel webhook returns 204 No Content on success. Surface a failed POST so the shell's
    // resilience (ADR 0005) can log/retry it; a dropped notification must not pass silently.
    if (!res.ok) throw new Error(`comms-discord: webhook POST failed: ${res.status}`);
  }
}

// Real-I/O default: maps a global-fetch Response to the minimal shape this adapter needs.
/* v8 ignore start */
const defaultHttp: HttpClient = async (url, init) => {
  const res = await fetch(url, init);
  return { ok: res.ok, status: res.status };
};
/* v8 ignore stop */
