// The webhook host surface (ADR 0014 D2/D3): a minimal node:http server for Discord's interactions
// endpoint. IAM is open (Discord cannot present OIDC), so EVERY request is Ed25519-verified against
// the application public key over the exact raw bytes — an unsigned request never reaches parsing.
// The D6 ack: the HTTP response is an immediate DEFERRED (type 5), the handler runs after it, and the
// outcome lands via the injected editOriginal. Everything effectful is injected, so the whole surface
// is unit-testable over loopback with real signatures and no Discord/GCP.

import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { KeyObject } from 'node:crypto';
import { verifyInteraction, type ParsedCommand } from '@bonfire/comms-discord';
import { routeInteraction } from './interaction.js';

// Discord interaction response types.
const PONG = 1;
const CHANNEL_MESSAGE = 4;
const DEFERRED_CHANNEL_MESSAGE = 5;
const EPHEMERAL = 64; // message flag

const MAX_BODY_BYTES = 1_048_576; // an interaction payload is small; anything bigger is not Discord

export interface DiscordServerDeps {
  publicKey: KeyObject;
  channelId?: string | undefined; // single-entry channel routing (unset = serve any channel)
  // Run one command; `reply` edits the deferred @original. The server never builds handlers itself.
  handleCommand: (parsed: ParsedCommand, ctx: { authorized: boolean }, reply: (content: string) => Promise<void>) => Promise<void>;
  editOriginal: (token: string, content: string) => Promise<void>;
  log: { info(msg: string): void; error(msg: string): void };
}

export function createDiscordServer(deps: DiscordServerDeps): Server {
  return createServer((req, res) => {
    const respond = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    // /health, NOT /healthz: Google's frontend intercepts /healthz on run.app hosts and answers its
    // own 404 before the request ever reaches the container (found live in the batched run).
    if (req.method === 'GET' && req.url === '/health') {
      respond(200, { ok: true });
      return;
    }
    if (req.method !== 'POST' || req.url !== '/interactions') {
      respond(404, { error: 'not found' });
      return;
    }

    void readBody(req)
      .then((rawBody) => {
        if (rawBody === null) {
          respond(413, { error: 'payload too large' });
          return;
        }
        // Ed25519 first (ADR 0014 D2): headers + exact raw bytes. Reject before any JSON parsing.
        const signatureHex = header(req, 'x-signature-ed25519');
        const timestamp = header(req, 'x-signature-timestamp');
        if (
          signatureHex === undefined ||
          timestamp === undefined ||
          !verifyInteraction(deps.publicKey, { signatureHex, timestamp, rawBody })
        ) {
          respond(401, { error: 'invalid request signature' });
          return;
        }

        const decision = routeInteraction(parseJson(rawBody), { channelId: deps.channelId });
        switch (decision.kind) {
          case 'pong':
            respond(200, { type: PONG });
            return;
          case 'bad-request':
            respond(400, { error: 'unsupported interaction' });
            return;
          case 'reject':
            respond(200, { type: CHANNEL_MESSAGE, data: { content: decision.content, flags: EPHEMERAL } });
            return;
          case 'command': {
            // Ack inside Discord's 3s window; the work continues after the response (the service runs
            // with CPU always allocated — ADR 0014 D3 — so this continuation is not throttled).
            respond(200, { type: DEFERRED_CHANNEL_MESSAGE });
            const reply = (content: string): Promise<void> => deps.editOriginal(decision.token, content);
            deps.log.info(`interaction: ${decision.parsed.tier}/${decision.parsed.intent.tag} (authorized=${String(decision.authorized)})`);
            void deps
              .handleCommand(decision.parsed, { authorized: decision.authorized }, reply)
              .catch((err: unknown) => {
                // The handler replies on use-case failures itself; this catches reply/transport
                // failures so a dropped interaction never kills the host (ADR 0005 shell stance).
                deps.log.error(`interaction failed past the handler: ${messageOf(err)}`);
              });
            return;
          }
        }
      })
      .catch((err: unknown) => {
        deps.log.error(`request failed: ${messageOf(err)}`);
        respond(500, { error: 'internal error' });
      });
  });
}

// Collect the raw request bytes (the signature covers them verbatim); null if the cap is exceeded.
function readBody(req: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.removeAllListeners('data');
        req.removeAllListeners('end');
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' ? value : undefined;
}

// A verified-but-unparsable body routes as bad-request rather than crashing the request.
function parseJson(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    return undefined;
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
