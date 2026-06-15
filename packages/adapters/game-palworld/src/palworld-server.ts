// PalworldServer — GameServerPort over the Palworld REST API (Basic auth). The HTTP client is
// injectable so all logic is unit-testable with a fake; the default uses global fetch. RCON
// (rcon-client) is a possible alternative transport, not used in this slice.

import type { GameServerPort, GameStatus, PlayerInfo } from '@bonfire/core';
import { parsePlayers } from './parse.js';

export interface HttpInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type HttpClient = (url: string, init?: HttpInit) => Promise<HttpResponse>;

export interface PalworldServerOptions {
  baseUrl: string; // e.g. http://127.0.0.1:8212
  adminPassword: string;
  http?: HttpClient;
}

export class PalworldServer implements GameServerPort {
  private readonly baseUrl: string;
  private readonly authHeader: string;
  private readonly http: HttpClient;

  constructor(opts: PalworldServerOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.authHeader = `Basic ${Buffer.from(`admin:${opts.adminPassword}`).toString('base64')}`;
    // The `??` default is the global-fetch client — exercised by integration, not unit.
    /* v8 ignore next */
    this.http = opts.http ?? defaultHttp;
  }

  async status(): Promise<GameStatus> {
    try {
      const res = await this.get('/v1/api/players');
      if (!res.ok) return { tag: 'Unreachable' };
      return { tag: 'Online', players: parsePlayers(await res.json()).length };
    } catch {
      return { tag: 'Unreachable' };
    }
  }

  async getActivePlayers(): Promise<PlayerInfo[]> {
    const res = await this.get('/v1/api/players');
    if (!res.ok) throw new Error(`palworld REST GET /players failed: ${res.status}`);
    return parsePlayers(await res.json());
  }

  async saveAndShutdown(opts: { graceSeconds: number; message?: string }): Promise<void> {
    // Save first, then announce + shut down after the grace window (clean shutdown order).
    await this.post('/v1/api/save', {});
    await this.post('/v1/api/shutdown', {
      waittime: opts.graceSeconds,
      message: opts.message ?? 'The bonfire rests. Saving and shutting down.',
    });
  }

  private get(path: string): Promise<HttpResponse> {
    return this.http(`${this.baseUrl}${path}`, { headers: { Authorization: this.authHeader } });
  }

  private post(path: string, body: unknown): Promise<HttpResponse> {
    return this.http(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: { Authorization: this.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
}

/* v8 ignore start */
const defaultHttp: HttpClient = (url, init) => fetch(url, init);
/* v8 ignore stop */
