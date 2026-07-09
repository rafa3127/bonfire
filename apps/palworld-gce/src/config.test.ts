import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const required = { ADMIN_PASSWORD: 'secret', GCP_PROJECT: 'bonfire-servers', GCS_BUCKET: 'bonfire-bucket' };

describe('loadConfig (gce)', () => {
  it('applies cloud defaults when only the required vars are set', () => {
    const config = loadConfig(required);
    expect(config.bucket).toBe('bonfire-bucket');
    expect(config.compute).toMatchObject({
      project: 'bonfire-servers',
      zone: 'us-central1-a',
      machineType: 'e2-standard-4',
      dataDiskSizeGb: 30,
      networkTag: 'bonfire-game',
    });
    expect(config.compute.agentImage).toBeUndefined(); // no agent sidecar unless AGENT_IMAGE is set
    // The agent env mirrors the REST creds + session tuning under the agent's own var names.
    expect(config.compute.agentEnv).toMatchObject({ ADMIN_PASSWORD: 'secret', REST_PORT: '8212', POLL_INTERVAL_MS: '30000' });
    expect(config.spec.name).toBe('palworld');
    expect(config.spec.image).toBe('thijsvanloef/palworld-server-docker:latest');
    // The game (UDP) port leads so it becomes the address GceCompute surfaces.
    expect(config.spec.ports[0]).toEqual({ port: 8211, protocol: 'udp' });
    // The query port rides in the spec (public surface — the host firewall derives from it) AND in
    // the container env, so the game's -queryport and the firewall cannot diverge.
    expect(config.spec.ports[1]).toEqual({ port: 27015, protocol: 'udp' });
    expect(config.spec.env['QUERY_PORT']).toBe('27015');
    expect(loadConfig({ ...required, QUERY_PORT: '27016' }).spec.ports[1]).toEqual({ port: 27016, protocol: 'udp' });
    expect(config.spec.volumes).toEqual([{ name: 'data', mountPath: '/palworld' }]);
    expect(config.spec.env).toMatchObject({ ADMIN_PASSWORD: 'secret', REST_API_ENABLED: 'true', COMMUNITY: 'true' });
    expect(config.spec.env['SERVER_PASSWORD']).toBeUndefined();
    expect(loadConfig({ ...required, SERVER_PASSWORD: 'shhh' }).spec.env['SERVER_PASSWORD']).toBe('shhh');
    // Global Palbox: Bonfire defaults BOTH directions on (the game defaults them off), overridable.
    expect(config.spec.env['ALLOW_GLOBAL_PALBOX_IMPORT']).toBe('true');
    expect(config.spec.env['ALLOW_GLOBAL_PALBOX_EXPORT']).toBe('true');
    expect(
      loadConfig({ ...required, ALLOW_GLOBAL_PALBOX_IMPORT: 'false' }).spec.env['ALLOW_GLOBAL_PALBOX_IMPORT'],
    ).toBe('false');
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

  it('enables the agent sidecar + least-privilege SA when AGENT_IMAGE / VM_SERVICE_ACCOUNT are set', () => {
    const config = loadConfig({
      ...required,
      AGENT_IMAGE: 'us-docker.pkg.dev/p/bonfire/agent:1',
      POLL_INTERVAL_MS: '5000',
      VM_SERVICE_ACCOUNT: 'bonfire-vm@p.iam.gserviceaccount.com',
    });
    expect(config.compute.agentImage).toBe('us-docker.pkg.dev/p/bonfire/agent:1');
    expect(config.compute.agentEnv?.POLL_INTERVAL_MS).toBe('5000');
    expect(config.compute.serviceAccountEmail).toBe('bonfire-vm@p.iam.gserviceaccount.com');
  });

  it('wires the heartbeat bucket into the agent env when set — and omits it when not', () => {
    const withBucket = loadConfig({ ...required, HEARTBEAT_BUCKET: 'hb-bucket' });
    expect(withBucket.compute.agentEnv).toMatchObject({ HEARTBEAT_BUCKET: 'hb-bucket', HEARTBEAT_PREFIX: 'heartbeats/' });
    const without = loadConfig(required);
    expect(without.compute.agentEnv?.HEARTBEAT_BUCKET).toBeUndefined();
    expect(without.compute.agentEnv?.HEARTBEAT_PREFIX).toBeUndefined();
  });

  it('omits agentImage and serviceAccountEmail by default (game-only, default SA)', () => {
    const config = loadConfig(required);
    expect(config.compute.agentImage).toBeUndefined();
    expect(config.compute.serviceAccountEmail).toBeUndefined();
  });

  it('requires ADMIN_PASSWORD, GCP_PROJECT and GCS_BUCKET', () => {
    expect(() => loadConfig({ GCP_PROJECT: 'p', GCS_BUCKET: 'b' })).toThrow();
    expect(() => loadConfig({ ADMIN_PASSWORD: 's', GCS_BUCKET: 'b' })).toThrow();
    expect(() => loadConfig({ ADMIN_PASSWORD: 's', GCP_PROJECT: 'p' })).toThrow();
  });
});
