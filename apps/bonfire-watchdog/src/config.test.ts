import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const REQUIRED = {
  GCP_PROJECT: 'bonfire-servers',
  GCS_BUCKET: 'save-bucket',
  HEARTBEAT_BUCKET: 'heartbeat-bucket',
};

describe('loadConfig', () => {
  it('applies the documented defaults over the required minimum', () => {
    expect(loadConfig(REQUIRED)).toEqual({
      gcp: { project: 'bonfire-servers', zone: 'us-central1-a' },
      archiveBucket: 'save-bucket',
      heartbeat: { bucket: 'heartbeat-bucket', prefix: 'heartbeats/' },
      networkTag: 'bonfire-game',
      sweep: { hibernateGraceMs: 1_800_000, staleHeartbeatMs: 600_000 },
      port: 8080,
    });
  });

  it('honours explicit overrides (coercing the numerics)', () => {
    const config = loadConfig({
      ...REQUIRED,
      GCP_ZONE: 'us-east1-b',
      NETWORK_TAG: 'custom-tag',
      HEARTBEAT_PREFIX: 'hb/',
      HIBERNATE_GRACE_MS: '60000',
      STALE_HEARTBEAT_MS: '30000',
      PORT: '9999',
    });
    expect(config.gcp.zone).toBe('us-east1-b');
    expect(config.networkTag).toBe('custom-tag');
    expect(config.heartbeat.prefix).toBe('hb/');
    expect(config.sweep).toEqual({ hibernateGraceMs: 60_000, staleHeartbeatMs: 30_000 });
    expect(config.port).toBe(9999);
  });

  it('rejects a boot without the required targets', () => {
    expect(() => loadConfig({})).toThrow(/GCP_PROJECT/);
    expect(() => loadConfig({ GCP_PROJECT: 'p', HEARTBEAT_BUCKET: 'h' })).toThrow(/GCS_BUCKET/);
    expect(() => loadConfig({ GCP_PROJECT: 'p', GCS_BUCKET: 'b' })).toThrow(/HEARTBEAT_BUCKET/);
  });
});
