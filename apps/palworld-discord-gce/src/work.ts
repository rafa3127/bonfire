// The self-addressed work leg (ADR 0018 D2). Under request-based billing (cpu_idle=true — ADR 0018
// D3) the CPU is only allocated while a request is ACTIVE, so the minutes-long use-case work can no
// longer ride the interaction request's post-response shadow: the interaction acks DEFERRED and
// fire-and-forgets the parsed command to this service's own public URL as `POST /work`, and a fresh,
// fully-billed request carries the work. Three pieces, every effect injectable so all of it is
// unit-testable without a metadata server, a live service or Google's JWKS:
//  - the job shape + its zod parsing (`/work`'s body is external input, even when self-sent);
//  - the dispatcher: mint an OIDC id-token off the metadata server, POST the job, log-not-throw;
//  - the authorizer: `/work` accepts ONLY tokens minted by this service's own runtime SA.

import { z } from 'zod';
import type { ParsedCommand } from '@bonfire/comms-discord';

// Everything `POST /work` needs to resume where the interaction request left off: the parsed command,
// the game the originating channel routed to (ADR 0019 D1 — the work leg must resume against the
// right wiring), the caller's (already Ed25519-verified) admin authorization, and the interaction
// token that authorizes the deferred @original PATCH.
export interface WorkJob {
  readonly parsed: ParsedCommand;
  readonly game: string; // the wiring's instanceName, resolved from the channel at ack time
  readonly authorized: boolean;
  readonly interactionToken: string;
}

// Mirrors comms-discord's ParsedCommand exactly (tags from parse.ts's CommandIntent). Zod at the
// boundary, like every composition root: the body arrives over the network, however trusted the
// signer is.
const WorkJobSchema = z.object({
  parsed: z.object({
    intent: z.object({
      tag: z.enum(['Light', 'Status', 'Who', 'Help', 'Kindle', 'Wake', 'Rest', 'Hibernate', 'Destroy']),
    }),
    tier: z.enum(['gamer', 'admin']),
  }),
  game: z.string().min(1), // validated against the live wirings by the handler, not here (the map lives in main)
  authorized: z.boolean(),
  interactionToken: z.string().min(1),
});

// A verified-but-unparsable job routes as null (the server answers 400) rather than crashing /work.
export function parseWorkJob(body: unknown): WorkJob | null {
  const result = WorkJobSchema.safeParse(body);
  return result.success ? result.data : null;
}

// The minimal fetch slice this module needs (compute-gce's fetchSelfIdentity pattern), so both the
// metadata call and the self-POST are trivially fakeable.
export interface WorkResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}
export type WorkFetch = (
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: string },
) => Promise<WorkResponse>;

// The instance metadata server mints OIDC id-tokens signed by the runtime SA — no key material exists
// anywhere (same trust root as ADC). Format=full is unnecessary: the default token already carries
// email + email_verified, which is all the authorizer checks.
const IDENTITY_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity';

// Non-2xx is fatal to the dispatch — a work POST without a token could only ever 401 at the far end.
export async function fetchIdentityToken(fetchImpl: WorkFetch, audience: string): Promise<string> {
  const res = await fetchImpl(`${IDENTITY_URL}?audience=${encodeURIComponent(audience)}`, {
    headers: { 'Metadata-Flavor': 'Google' },
  });
  if (!res.ok) throw new Error(`identity token for ${audience} -> HTTP ${res.status}`);
  return (await res.text()).trim();
}

export interface WorkDispatcherDeps {
  readonly selfUrl: string; // the service's own public URL: the POST target AND the token audience
  readonly log: { error(msg: string): void };
  readonly fetchImpl?: WorkFetch;
}

// Fire-and-forget: the DEFERRED ack must never wait on (or die with) the self-POST, so dispatch is
// synchronous and every failure — token mint, transport, non-2xx — ends in the log, not in the
// interaction request (a lost saga is accepted behavior, ADR 0018 D2). The awaited response makes the
// dispatch leg a best-effort observer of the work's outcome; the work itself lives in ITS request.
export function createWorkDispatcher(deps: WorkDispatcherDeps): (job: WorkJob) => void {
  /* v8 ignore next */
  const fetchImpl = deps.fetchImpl ?? defaultFetch;
  return (job) => {
    void (async () => {
      const idToken = await fetchIdentityToken(fetchImpl, deps.selfUrl);
      const res = await fetchImpl(`${deps.selfUrl}/work`, {
        method: 'POST',
        headers: { authorization: `Bearer ${idToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(job),
      });
      if (!res.ok) throw new Error(`POST /work -> HTTP ${res.status}`);
    })().catch((err: unknown) => {
      deps.log.error(`work dispatch failed (${job.parsed.intent.tag}): ${err instanceof Error ? err.message : String(err)}`);
    });
  };
}

// The exact google-auth-library surface the authorizer needs (OAuth2Client satisfies it structurally),
// so the JWKS/signature machinery is substitutable in unit tests.
export interface IdTokenPayload {
  readonly email?: string;
  readonly email_verified?: boolean;
}
export interface IdTokenVerifier {
  verifyIdToken(options: { idToken: string; audience: string }): Promise<{ getPayload(): IdTokenPayload | undefined }>;
}

export interface WorkAuthorizerDeps {
  readonly verifier: IdTokenVerifier;
  readonly audience: string; // SELF_URL — the token must have been minted for this exact service
  readonly invokerSa: string; // WORK_INVOKER_SA — the service's own runtime SA email
}

// The service's IAM stays open for Discord (ADR 0014 D2), so /work is reachable by anyone — it
// therefore accepts ONLY a Google-signed OIDC id-token whose audience is this service and whose
// verified subject is our own runtime SA. Anything else — absent, malformed, expired, wrong audience,
// wrong caller — is a plain false; the server answers 401 with no body (nothing to explain to a
// caller that is not ourselves).
export function createWorkAuthorizer(deps: WorkAuthorizerDeps): (authorizationHeader: string | undefined) => Promise<boolean> {
  return async (authorizationHeader) => {
    if (authorizationHeader === undefined || !authorizationHeader.startsWith('Bearer ')) return false;
    const idToken = authorizationHeader.slice('Bearer '.length);
    try {
      const ticket = await deps.verifier.verifyIdToken({ idToken, audience: deps.audience });
      const payload = ticket.getPayload();
      return payload !== undefined && payload.email === deps.invokerSa && payload.email_verified === true;
    } catch {
      return false; // verifyIdToken throws on any signature/expiry/audience defect
    }
  };
}

/* v8 ignore start */
const defaultFetch: WorkFetch = async (url, init) => {
  const res = await fetch(url, init);
  return { ok: res.ok, status: res.status, text: () => res.text() };
};
/* v8 ignore stop */
