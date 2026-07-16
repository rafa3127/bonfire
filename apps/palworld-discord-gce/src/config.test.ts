import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const required = {
  DISCORD_PUBLIC_KEY: 'ab'.repeat(32),
  DISCORD_APP_ID: 'app-id',
  ADMIN_PASSWORD: 'secret',
  GCP_PROJECT: 'bonfire-servers',
  GCS_BUCKET: 'save-bucket',
  HEARTBEAT_BUCKET: 'hb-bucket',
};

describe('loadConfig (discord-gce)', () => {
  it('applies the cloud defaults over the required minimum', () => {
    const config = loadConfig(required);
    expect(config.discord).toEqual({
      publicKeyHex: 'ab'.repeat(32),
      appId: 'app-id',
      channelId: undefined,
    });
    expect(config.compute).toMatchObject({
      project: 'bonfire-servers',
      zone: 'us-central1-a',
      machineType: 'e2-standard-4',
      dataDiskSizeGb: 30,
      networkTag: 'bonfire-game',
    });
    expect(config.spec.name).toBe('palworld');
    expect(config.spec.ports[0]).toEqual({ port: 8211, protocol: 'udp' });
    // The query port rides in the spec (public surface — the host firewall derives from it) AND in
    // the container env, so the game's -queryport and the firewall cannot diverge.
    expect(config.spec.ports[1]).toEqual({ port: 27015, protocol: 'udp' });
    expect(config.spec.env['QUERY_PORT']).toBe('27015');
    expect(config.bucket).toBe('save-bucket');
    expect(config.heartbeat).toEqual({ bucket: 'hb-bucket', prefix: 'heartbeats/' });
    expect(config.game).toEqual({ restPort: 8212, gamePort: 8211, adminPassword: 'secret' });
    expect(config.work).toBeUndefined(); // no SELF_URL -> the deferred work stays in-process
    expect(config.port).toBe(8080);
  });

  it('registers with the EOS lobby by default and wires the server password (Xbox/Game-Pass path)', () => {
    const config = loadConfig({ ...required, SERVER_PASSWORD: 'shhh' });
    expect(config.spec.env['COMMUNITY']).toBe('true'); // -publiclobby: the only route for Store clients
    expect(config.spec.env['SERVER_PASSWORD']).toBe('shhh');
    const noPassword = loadConfig(required);
    expect(noPassword.spec.env['SERVER_PASSWORD']).toBeUndefined();
    expect(loadConfig({ ...required, COMMUNITY: 'false' }).spec.env['COMMUNITY']).toBe('false');
  });

  it('enables the Global Palbox in both directions by default (import needs export somewhere), overridable', () => {
    const config = loadConfig(required);
    expect(config.spec.env['ALLOW_GLOBAL_PALBOX_IMPORT']).toBe('true');
    expect(config.spec.env['ALLOW_GLOBAL_PALBOX_EXPORT']).toBe('true');
    expect(
      loadConfig({ ...required, ALLOW_GLOBAL_PALBOX_EXPORT: 'false' }).spec.env['ALLOW_GLOBAL_PALBOX_EXPORT'],
    ).toBe('false');
  });

  it('ALWAYS wires the heartbeat into the agent sidecar env (this host cannot serve /status without it)', () => {
    const config = loadConfig(required);
    expect(config.compute.agentEnv).toMatchObject({
      ADMIN_PASSWORD: 'secret',
      HEARTBEAT_BUCKET: 'hb-bucket',
      HEARTBEAT_PREFIX: 'heartbeats/',
    });
  });

  it('forwards the ready announcement to the agent env (ADR 0018 D1): GAME_PORT always, webhook when set', () => {
    const silent = loadConfig(required);
    expect(silent.compute.agentEnv).toMatchObject({ GAME_PORT: '8211' });
    expect(silent.compute.agentEnv?.['DISCORD_CHANNEL_WEBHOOK_URL']).toBeUndefined(); // unset -> silent agent

    const announcing = loadConfig({
      ...required,
      DISCORD_CHANNEL_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/t',
      GAME_PORT: '9000',
    });
    expect(announcing.compute.agentEnv).toMatchObject({
      DISCORD_CHANNEL_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/t',
      GAME_PORT: '9000',
    });
    // The host itself no longer posts announcements — the webhook only exists in the agent env.
    expect(announcing.discord).not.toHaveProperty('channelWebhookUrl');
  });

  it('honours the optional Discord routing + platform config', () => {
    const config = loadConfig({
      ...required,
      DISCORD_CHANNEL_ID: 'chan-1',
      AGENT_IMAGE: 'repo/agent:1',
      VM_SERVICE_ACCOUNT: 'bonfire-vm@p.iam.gserviceaccount.com',
    });
    expect(config.discord.channelId).toBe('chan-1');
    expect(config.compute.agentImage).toBe('repo/agent:1');
    expect(config.compute.serviceAccountEmail).toBe('bonfire-vm@p.iam.gserviceaccount.com');
  });

  it('wires the work leg (ADR 0018 D2) from SELF_URL + WORK_INVOKER_SA, normalizing a trailing slash', () => {
    const config = loadConfig({
      ...required,
      SELF_URL: 'https://bonfire-discord-123.us-east1.run.app/',
      WORK_INVOKER_SA: 'bonfire-discord@p.iam.gserviceaccount.com',
    });
    expect(config.work).toEqual({
      selfUrl: 'https://bonfire-discord-123.us-east1.run.app',
      invokerSa: 'bonfire-discord@p.iam.gserviceaccount.com',
    });
  });

  it('refuses half a work leg: SELF_URL and WORK_INVOKER_SA only come together', () => {
    expect(() => loadConfig({ ...required, SELF_URL: 'https://svc.run.app' })).toThrow(/set together/);
    expect(() => loadConfig({ ...required, WORK_INVOKER_SA: 'sa@p.iam.gserviceaccount.com' })).toThrow(/set together/);
    expect(() => loadConfig({ ...required, SELF_URL: 'not-a-url', WORK_INVOKER_SA: 'sa@p.iam.gserviceaccount.com' })).toThrow();
  });

  it('rejects a boot missing any required target', () => {
    for (const key of Object.keys(required)) {
      const env: Record<string, string | undefined> = { ...required };
      delete env[key];
      expect(() => loadConfig(env), `missing ${key}`).toThrow();
    }
  });
});
