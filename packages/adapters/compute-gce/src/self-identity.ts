// Self-identification off the GCE metadata server (ADR 0010 D1). An in-VM agent must learn the
// project / zone / instance name of the VM it is itself running on so it can later stop that exact
// instance. The metadata server answers plain-text over HTTP at a link-local address, but only to
// requests carrying the `Metadata-Flavor: Google` header. `fetch` is injected so the parsing and
// request shape are fully unit-testable without a real metadata server; the live wiring (real fetch
// against metadata.google.internal) is exercised only in the batched in-VM run. ADR 0018 D1 adds the
// external-IP read: the same server also knows the VM's public address, for the join announcement.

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

// One metadata GET: plain text, mandatory Metadata-Flavor header. Any non-2xx is fatal — a metadata
// value the agent cannot trust is worse than a crash (it could act on the wrong instance/address).
async function getMetadata(fetchImpl: FetchLike, path: string): Promise<string> {
  const res = await fetchImpl(`${BASE}${path}`, { headers: { ...METADATA_HEADER } });
  if (!res.ok) throw new Error(`metadata ${path} -> HTTP ${res.status}`);
  return (await res.text()).trim();
}

// The zone arrives as a resource path, e.g. "projects/123456789/zones/us-central1-a"; the adapter
// wants just the bare zone ("us-central1-a"). lastIndexOf keeps it total: no slash -> the whole
// string is the zone; a trailing slash -> empty -> a clear error rather than a silent bad zone.
export function parseZone(zonePath: string): string {
  const trimmed = zonePath.trim();
  const zone = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  if (zone === '') throw new Error(`unexpected zone metadata: "${zonePath}"`);
  return zone;
}

// Read name + zone + project-id from the metadata server in parallel.
export async function fetchSelfIdentity(fetchImpl: FetchLike): Promise<SelfIdentity> {
  const [instanceName, zoneRaw, project] = await Promise.all([
    getMetadata(fetchImpl, '/instance/name'),
    getMetadata(fetchImpl, '/instance/zone'),
    getMetadata(fetchImpl, '/project/project-id'),
  ]);
  return { instanceName, zone: parseZone(zoneRaw), project };
}

// The VM's own public address (ADR 0018 D1): the external IP of the first NIC's first access config —
// exactly the shape the Terraform module provisions (one NIC, one access config). Lets the in-VM agent
// build the "join at <ip>:<port>" announcement without any out-of-VM address lookup or heartbeat wait.
export async function fetchExternalIp(fetchImpl: FetchLike): Promise<string> {
  return getMetadata(fetchImpl, '/instance/network-interfaces/0/access-configs/0/external-ip');
}
