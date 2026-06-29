import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const required = { ADMIN_PASSWORD: 'secret', GCP_PROJECT: 'bonfire-servers', GCS_BUCKET: 'bonfire-bucket' };

describe('loadConfig (gce)', () => {
  it('applies cloud defaults when only the required vars are set', () => {
    const config = loadConfig(required);
    expect(config.bucket).toBe('bonfire-bucket');
    expect(config.compute).toEqual({
      project: 'bonfire-servers',
      zone: 'us-central1-a',
      machineType: 'e2-standard-4',
      dataDiskSizeGb: 30,
      networkTag: 'bonfire-game',
    });
    expect(config.spec.name).toBe('palworld');
    expect(config.spec.image).toBe('thijsvanloef/palworld-server-docker:latest');
    // The game (UDP) port leads so it becomes the address GceCompute surfaces.
    expect(config.spec.ports[0]).toEqual({ port: 8211, protocol: 'udp' });
    expect(config.spec.volumes).toEqual([{ name: 'data', mountPath: '/palworld' }]);
    expect(config.spec.env).toMatchObject({ ADMIN_PASSWORD: 'secret', REST_API_ENABLED: 'true' });
    expect(config.game).toEqual({ restPort: 8212, adminPassword: 'secret' });
    expect(config.session.defaultGraceSeconds).toBe(30);
  });

  it('overrides via env (zone, machine type, disk, instance name)', () => {
    const config = loadConfig({
      ...required,
      GCP_ZONE: 'us-east1-b',
      MACHINE_TYPE: 'e2-standard-2',
      DATA_DISK_GB: '50',
      INSTANCE_NAME: 'palworld-eu',
    });
    expect(config.compute.zone).toBe('us-east1-b');
    expect(config.compute.machineType).toBe('e2-standard-2');
    expect(config.compute.dataDiskSizeGb).toBe(50);
    expect(config.spec.name).toBe('palworld-eu');
  });

  it('requires ADMIN_PASSWORD, GCP_PROJECT and GCS_BUCKET', () => {
    expect(() => loadConfig({ GCP_PROJECT: 'p', GCS_BUCKET: 'b' })).toThrow();
    expect(() => loadConfig({ ADMIN_PASSWORD: 's', GCS_BUCKET: 'b' })).toThrow();
    expect(() => loadConfig({ ADMIN_PASSWORD: 's', GCP_PROJECT: 'p' })).toThrow();
  });
});
