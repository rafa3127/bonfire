// Self-identification off the GCE metadata server (ADR 0010 D1). An in-VM agent must learn the
// project / zone / instance name of the VM it is itself running on so it can later stop that exact
// instance. The metadata server answers plain-text over HTTP at a link-local address, but only to
// requests carrying the `Metadata-Flavor: Google` header. `fetch` is injected so the parsing and
// request shape are fully unit-testable without a real metadata server; the live wiring (real fetch
// against metadata.google.internal) is exercised only in the batched in-VM run.

export interface SelfIdentity {
  readonly project: string;
  readonly zone: string;
  readonly instanceName: string;
}

// The minimal slice of the WHATWG `fetch` Response this module needs (so a fake is trivial to build).
export interface MetadataResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}
export type FetchLike = (url: string, init: { headers: Record<string, string> }) => Promise<MetadataResponse>;

const BASE = 'http://metadata.google.internal/computeMetadata/v1';
const METADATA_HEADER: Record<string, string> = { 'Metadata-Flavor': 'Google' };

// The zone arrives as a resource path, e.g. "projects/123456789/zones/us-central1-a"; the adapter
// wants just the bare zone ("us-central1-a"). lastIndexOf keeps it total: no slash -> the whole
// string is the zone; a trailing slash -> empty -> a clear error rather than a silent bad zone.
export function parseZone(zonePath: string): string {
  const trimmed = zonePath.trim();
  const zone = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  if (zone === '') throw new Error(`unexpected zone metadata: "${zonePath}"`);
  return zone;
}

// Read name + zone + project-id from the metadata server in parallel. Any non-2xx is fatal: without a
// trustworthy self-identity the agent must not act (it could otherwise stop the wrong instance).
export async function fetchSelfIdentity(fetchImpl: FetchLike): Promise<SelfIdentity> {
  const get = async (path: string): Promise<string> => {
    const res = await fetchImpl(`${BASE}${path}`, { headers: { ...METADATA_HEADER } });
    if (!res.ok) throw new Error(`metadata ${path} -> HTTP ${res.status}`);
    return (await res.text()).trim();
  };
  const [instanceName, zoneRaw, project] = await Promise.all([
    get('/instance/name'),
    get('/instance/zone'),
    get('/project/project-id'),
  ]);
  return { instanceName, zone: parseZone(zoneRaw), project };
}
