import { describe, expect, it } from 'vitest';
import { fetchExternalIp, fetchSelfIdentity, parseZone, type FetchLike, type MetadataResponse } from './self-identity.js';

describe('parseZone', () => {
  it('extracts the bare zone from a metadata resource path', () => {
    expect(parseZone('projects/123456789/zones/us-central1-a')).toBe('us-central1-a');
  });

  it('accepts an already-bare zone (no slash)', () => {
    expect(parseZone('us-central1-a')).toBe('us-central1-a');
  });

  it('trims surrounding whitespace from the raw value', () => {
    expect(parseZone('projects/1/zones/europe-west1-b\n')).toBe('europe-west1-b');
  });

  it('throws on a path with no zone segment (trailing slash)', () => {
    expect(() => parseZone('projects/1/zones/')).toThrow(/unexpected zone metadata/);
  });
});

describe('fetchSelfIdentity', () => {
  const ok = (body: string): MetadataResponse => ({ ok: true, status: 200, text: () => Promise.resolve(body) });

  // A fetch fake that routes by path and records the headers it was called with.
  function routingFetch(byPath: Record<string, MetadataResponse>): { fetch: FetchLike; headers: Record<string, string>[] } {
    const headers: Record<string, string>[] = [];
    const fetch: FetchLike = (url, init) => {
      headers.push(init.headers);
      const match = Object.entries(byPath).find(([path]) => url.endsWith(path));
      if (match === undefined) throw new Error(`unexpected metadata URL: ${url}`);
      return Promise.resolve(match[1]);
    };
    return { fetch, headers };
  }

  it('reads name, zone and project, sending the Metadata-Flavor header', async () => {
    const { fetch, headers } = routingFetch({
      '/instance/name': ok('palworld'),
      '/instance/zone': ok('projects/42/zones/us-central1-a'),
      '/project/project-id': ok('bonfire-proj\n'),
    });

    const identity = await fetchSelfIdentity(fetch);

    expect(identity).toEqual({ instanceName: 'palworld', zone: 'us-central1-a', project: 'bonfire-proj' });
    expect(headers).not.toHaveLength(0);
    for (const h of headers) expect(h['Metadata-Flavor']).toBe('Google');
  });

  it('throws when the metadata server answers non-2xx', async () => {
    const { fetch } = routingFetch({
      '/instance/name': { ok: false, status: 500, text: () => Promise.resolve('') },
      '/instance/zone': ok('projects/42/zones/us-central1-a'),
      '/project/project-id': ok('bonfire-proj'),
    });

    await expect(fetchSelfIdentity(fetch)).rejects.toThrow(/HTTP 500/);
  });

  describe('fetchExternalIp', () => {
    const IP_PATH = '/instance/network-interfaces/0/access-configs/0/external-ip';

    it('reads the first access-config external IP, sending the Metadata-Flavor header', async () => {
      const { fetch, headers } = routingFetch({ [IP_PATH]: ok('34.42.7.13\n') });

      await expect(fetchExternalIp(fetch)).resolves.toBe('34.42.7.13');
      expect(headers).toHaveLength(1);
      expect(headers[0]?.['Metadata-Flavor']).toBe('Google');
    });

    it('throws when the metadata server answers non-2xx (e.g. no access config attached)', async () => {
      const { fetch } = routingFetch({ [IP_PATH]: { ok: false, status: 404, text: () => Promise.resolve('') } });

      await expect(fetchExternalIp(fetch)).rejects.toThrow(/HTTP 404/);
    });
  });
});
