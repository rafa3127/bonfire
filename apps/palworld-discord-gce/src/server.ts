// The webhook host surface (ADR 0014 D2): a minimal node:http server for Discord's interactions
// endpoint. IAM is open (Discord cannot present OIDC), so EVERY request is Ed25519-verified against
// the application public key over the exact raw bytes — an unsigned request never reaches parsing.
// The ack: the HTTP response is an immediate DEFERRED (type 5); the outcome lands via the injected
// editOriginal. Request-shaped since ADR 0018 D2: with `work` wired, the deferred work does not ride
// the dying interaction request — it leaves as a fire-and-forget self-addressed POST and comes back
// as `POST /work` (OIDC-gated: only our own runtime SA), whose duration IS the billed work. Everything
// effectful is injected, so the whole surface is unit-testable over loopback with real signatures and
// no Discord/GCP.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { KeyObject } from 'node:crypto';
import { verifyInteraction, type ParsedCommand } from '@bonfire/comms-discord';
import { routeInteraction } from './interaction.js';
import { parseWorkJob, type WorkJob } from './work.js';

// Discord interaction response types.
const PONG = 1;
const CHANNEL_MESSAGE = 4;
const DEFERRED_CHANNEL_MESSAGE = 5;
const EPHEMERAL = 64; // message flag

const MAX_BODY_BYTES = 1_048_576; // an interaction payload is small; anything bigger is not Discord

// The self-addressed work leg (ADR 0018 D2), wired in the cloud (SELF_URL configured).
export interface WorkLegDeps {
  // Fire-and-forget the job to our own /work after the DEFERRED ack; must never throw (failures log).
  dispatch: (job: WorkJob) => void;
  // Gate POST /work: true only for an OIDC id-token minted by this service's own runtime SA.
  authorize: (authorizationHeader: string | undefined) => Promise<boolean>;
}

export interface DiscordServerDeps {
  publicKey: KeyObject;
  // Channel -> game routing (ADR 0019 D1): the composition root's map, as a lookup. Undefined means
  // the channel controls no bonfire and the interaction is refused ephemerally.
  gameForChannel: (channelId: string | undefined) => string | undefined;
  // Run one command against the named game's wiring; `reply` edits the deferred @original. The
  // server never builds handlers itself.
  handleCommand: (
    parsed: ParsedCommand,
    ctx: { authorized: boolean },
    reply: (content: string) => Promise<void>,
    game: string,
  ) => Promise<void>;
  editOriginal: (token: string, content: string) => Promise<void>;
  // Present in the cloud: command work leaves on a self-addressed request (ADR 0018 D2). Absent
  // (local/smoke runs, no SELF_URL): the work runs in-process after the ack, the pre-0018 shape.
  work?: WorkLegDeps | undefined;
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
    // The work leg's return trip (ADR 0018 D2). Only exists where the leg is wired; on the local
    // hosts the route is a plain 404.
    if (req.method === 'POST' && req.url === '/work') {
      const work = deps.work;
      if (work === undefined) {
        respond(404, { error: 'not found' });
        return;
      }
      void handleWork(deps, work, req, res, respond).catch((err: unknown) => {
        // The handler replies on use-case failures itself; this catches reply/transport failures so
        // a dropped work request never kills the host (ADR 0005 shell stance).
        deps.log.error(`work request failed: ${messageOf(err)}`);
        if (!res.headersSent) respond(500, { error: 'internal error' });
      });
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

        const decision = routeInteraction(parseJson(rawBody), { gameForChannel: deps.gameForChannel });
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
            // Ack inside Discord's 3s window — sent before, and independent of, whatever carries the
            // work. With the work leg wired the continuation does NOT ride this dying request (the
            // CPU is request-shaped now — ADR 0018 D3): the job leaves as a fire-and-forget
            // self-addressed POST and a fresh, fully-billed /work request executes it.
            respond(200, { type: DEFERRED_CHANNEL_MESSAGE });
            deps.log.info(
              `interaction: ${decision.parsed.tier}/${decision.parsed.intent.tag} -> ${decision.game} (authorized=${String(decision.authorized)})`,
            );
            if (deps.work !== undefined) {
              deps.work.dispatch({
                parsed: decision.parsed,
                game: decision.game,
                authorized: decision.authorized,
                interactionToken: decision.token,
              });
              return;
            }
            // No work leg (local/smoke): the pre-ADR-0018 in-process continuation.
            const reply = (content: string): Promise<void> => deps.editOriginal(decision.token, content);
            void deps
              .handleCommand(decision.parsed, { authorized: decision.authorized }, reply, decision.game)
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

// POST /work (ADR 0018 D2): the deferred continuation as its OWN request, so under request-based
// billing the CPU is fully allocated for exactly the duration of the use-case. The 200 goes out only
// once the work (and its @original PATCH) is done — the request's lifetime IS the billed work. Note
// the operations gate is untouched by the split: max-instances stays 1 (ADR 0016 D1), so the ack
// request and its work request share one process and the in-memory gate keeps its view.
async function handleWork(
  deps: DiscordServerDeps,
  work: WorkLegDeps,
  req: IncomingMessage,
  res: ServerResponse,
  respond: (status: number, body: unknown) => void,
): Promise<void> {
  // OIDC first: nothing — not even the body — is parsed before the token check. Failures answer
  // 401 with no body: the only legitimate caller is ourselves, so there is nothing to explain.
  if (!(await work.authorize(header(req, 'authorization')))) {
    res.writeHead(401);
    res.end();
    return;
  }
  const rawBody = await readBody(req);
  if (rawBody === null) {
    respond(413, { error: 'payload too large' });
    return;
  }
  const job = parseWorkJob(parseJson(rawBody));
  if (job === null) {
    respond(400, { error: 'unsupported work job' });
    return;
  }
  deps.log.info(`work: ${job.parsed.tier}/${job.parsed.intent.tag} -> ${job.game} (authorized=${String(job.authorized)})`);
  const reply = (content: string): Promise<void> => deps.editOriginal(job.interactionToken, content);
  await deps.handleCommand(job.parsed, { authorized: job.authorized }, reply, job.game);
  respond(200, { ok: true });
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
