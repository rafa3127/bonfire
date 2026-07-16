import { describe, expect, it } from 'vitest';
import { loadConfig, type GameWiring } from './config.js';

const required = {
  DISCORD_PUBLIC_KEY: 'ab'.repeat(32),
  DISCORD_APP_ID: 'app-id',
  ADMIN_PASSWORD: 'secret',
  GCP_PROJECT: 'bonfire-servers',
  GCS_BUCKET: 'save-bucket',
  HEARTBEAT_BUCKET: 'hb-bucket',
};

// The full second-game group (ADR 0019 D1): the required members plus a channel webhook.
const astroneer = {
  ASTRONEER_CHANNEL_ID: 'chan-astro',
  ASTRONEER_CHANNEL_WEBHOOK_URL: 'https://discord.com/api/webhooks/2/astro-tok',
  ASTRONEER_OWNER_NAME: 'TheOwner',
  ASTRONEER_SERVER_PASSWORD: 'join-pass',
  ASTRONEER_CONSOLE_PASSWORD: 'console-pass',
  ASTRONEER_AGENT_IMAGE: 'repo/astroneer-agent:1',
};

// With DISCORD_CHANNEL_ID unset the first game is the any-channel wildcard.
function palworld(config: ReturnType<typeof loadConfig>): GameWiring {
  const wiring = config.anyChannelGame;
  if (wiring === undefined) throw new Error('expected the palworld wildcard wiring');
  return wiring;
}

describe('loadConfig (discord-gce)', () => {
  it('applies the cloud defaults over the required minimum (one game, any channel)', () => {
    const config = loadConfig(required);
    expect(config.discord).toEqual({
      publicKeyHex: 'ab'.repeat(32),
      appId: 'app-id',
    });
    expect(config.games.size).toBe(0); // no channel-bound game: palworld serves any channel
    const pal = palworld(config);
    expect(pal.channelId).toBeUndefined();
    expect(pal.instanceName).toBe('palworld');
    expect(pal.compute).toMatchObject({
      project: 'bonfire-servers',
      zone: 'us-central1-a',
      machineType: 'e2-standard-4',
      dataDiskSizeGb: 30,
      networkTag: 'bonfire-game',
    });
    expect(pal.spec.name).toBe('palworld');
    expect(pal.spec.ports[0]).toEqual({ port: 8211, protocol: 'udp' });
    // The query port rides in the spec (public surface — the host firewall derives from it) AND in
    // the container env, so the game's -queryport and the firewall cannot diverge.
    expect(pal.spec.ports[1]).toEqual({ port: 27015, protocol: 'udp' });
    expect(pal.spec.env['QUERY_PORT']).toBe('27015');
    expect(config.bucket).toBe('save-bucket');
    expect(config.heartbeat).toEqual({ bucket: 'hb-bucket', prefix: 'heartbeats/' });
    expect(pal.control).toEqual({ kind: 'palworld', restPort: 8212, adminPassword: 'secret' });
    expect(config.work).toBeUndefined(); // no SELF_URL -> the deferred work stays in-process
    expect(config.port).toBe(8080);
  });

  it('registers with the EOS lobby by default and wires the server password (Xbox/Game-Pass path)', () => {
    const config = palworld(loadConfig({ ...required, SERVER_PASSWORD: 'shhh' }));
    expect(config.spec.env['COMMUNITY']).toBe('true'); // -publiclobby: the only route for Store clients
    expect(config.spec.env['SERVER_PASSWORD']).toBe('shhh');
    const noPassword = palworld(loadConfig(required));
    expect(noPassword.spec.env['SERVER_PASSWORD']).toBeUndefined();
    expect(palworld(loadConfig({ ...required, COMMUNITY: 'false' })).spec.env['COMMUNITY']).toBe('false');
  });

  it('enables the Global Palbox in both directions by default (import needs export somewhere), overridable', () => {
    const config = palworld(loadConfig(required));
    expect(config.spec.env['ALLOW_GLOBAL_PALBOX_IMPORT']).toBe('true');
    expect(config.spec.env['ALLOW_GLOBAL_PALBOX_EXPORT']).toBe('true');
    expect(
      palworld(loadConfig({ ...required, ALLOW_GLOBAL_PALBOX_EXPORT: 'false' })).spec.env['ALLOW_GLOBAL_PALBOX_EXPORT'],
    ).toBe('false');
  });

  it('ALWAYS wires the heartbeat into the agent sidecar env (this host cannot serve /status without it)', () => {
    const config = palworld(loadConfig(required));
    expect(config.compute.agentEnv).toMatchObject({
      ADMIN_PASSWORD: 'secret',
      HEARTBEAT_BUCKET: 'hb-bucket',
      HEARTBEAT_PREFIX: 'heartbeats/',
    });
  });

  it('forwards the ready announcement to the agent env (ADR 0018 D1): GAME_PORT always, webhook when set', () => {
    const silent = palworld(loadConfig(required));
    expect(silent.compute.agentEnv).toMatchObject({ GAME_PORT: '8211' });
    expect(silent.compute.agentEnv?.['DISCORD_CHANNEL_WEBHOOK_URL']).toBeUndefined(); // unset -> silent agent

    const announcing = palworld(
      loadConfig({
        ...required,
        DISCORD_CHANNEL_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/t',
        GAME_PORT: '9000',
      }),
    );
    expect(announcing.compute.agentEnv).toMatchObject({
      DISCORD_CHANNEL_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/t',
      GAME_PORT: '9000',
    });
  });

  it('honours the optional Discord routing + platform config (a bound channel moves palworld into the map)', () => {
    const config = loadConfig({
      ...required,
      DISCORD_CHANNEL_ID: 'chan-1',
      AGENT_IMAGE: 'repo/agent:1',
      VM_SERVICE_ACCOUNT: 'bonfire-vm@p.iam.gserviceaccount.com',
    });
    expect(config.anyChannelGame).toBeUndefined(); // channel-bound: no wildcard anymore
    const pal = config.games.get('chan-1');
    expect(pal?.channelId).toBe('chan-1');
    expect(pal?.compute.agentImage).toBe('repo/agent:1');
    expect(pal?.compute.serviceAccountEmail).toBe('bonfire-vm@p.iam.gserviceaccount.com');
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

// ADR 0019 D1: the second game as an optional mirrored env group.
describe('loadConfig (discord-gce) — the ASTRONEER_* group', () => {
  it('is absent by default: one game, no channel map entries', () => {
    const config = loadConfig(required);
    expect(config.games.size).toBe(0);
    expect(config.anyChannelGame?.instanceName).toBe('palworld');
  });

  it('yields the second wiring with the astroneer spec: ASTRO_SERVER_* env, game UDP port ONLY, wide /astroneer mount', () => {
    const config = loadConfig({ ...required, DISCORD_CHANNEL_ID: 'chan-pal', ...astroneer });
    expect(config.games.size).toBe(2);
    expect(config.games.get('chan-pal')?.instanceName).toBe('palworld');
    const astro = config.games.get('chan-astro');
    expect(astro?.instanceName).toBe('astroneer');
    expect(astro?.spec.name).toBe('astroneer');
    expect(astro?.spec.image).toBe('barumel/docker-astroneer-server:latest');
    expect(astro?.spec.env).toEqual({
      ASTRO_SERVER_NAME: 'Bonfire Astroneer',
      ASTRO_SERVER_OWNER_NAME: 'TheOwner',
      ASTRO_SERVER_PASSWORD: 'join-pass',
      ASTRO_SERVER_PORT: '8777',
      ASTRO_SERVER_AUTO_SAVE_INTERVAL: '60',
      CONSOLE_PORT: '1234',
      CONSOLE_PASSWORD: 'console-pass',
    });
    // NO ASTRO_SERVER_PUBLIC_IP: the image's WAN auto-resolve is correct on a real public IP, and a
    // wrong PublicIP kills the server ~60s after boot (hito 6, defect 6).
    expect(astro?.spec.env['ASTRO_SERVER_PUBLIC_IP']).toBeUndefined();
    // The TCP console stays closed at the VPC layer (ADR 0019 D3): only the game UDP port is public.
    expect(astro?.spec.ports).toEqual([{ port: 8777, protocol: 'udp' }]);
    expect(astro?.spec.volumes).toEqual([{ name: 'data', mountPath: '/astroneer' }]);
    expect(astro?.control).toEqual({ kind: 'astroneer', consolePort: 1234, consolePassword: 'console-pass' });
  });

  it('builds the astroneer agent env: CONSOLE_* control plane, 30-min ember grace, its own channel webhook', () => {
    const config = loadConfig({ ...required, DISCORD_CHANNEL_ID: 'chan-pal', ...astroneer });
    const astro = config.games.get('chan-astro');
    expect(astro?.compute.agentImage).toBe('repo/astroneer-agent:1');
    expect(astro?.compute.agentEnv).toMatchObject({
      CONSOLE_PASSWORD: 'console-pass',
      CONSOLE_PORT: '1234',
      GAME_PORT: '8777',
      EMBER_GRACE_MS: '1800000', // per-game idle economics (ADR 0019 D1): 30 min vs palworld's 10
      HEARTBEAT_BUCKET: 'hb-bucket',
      HEARTBEAT_PREFIX: 'heartbeats/',
      DISCORD_CHANNEL_WEBHOOK_URL: 'https://discord.com/api/webhooks/2/astro-tok',
    });
    // The Palworld control-plane creds must NOT leak into the astroneer agent.
    expect(astro?.compute.agentEnv?.['ADMIN_PASSWORD']).toBeUndefined();
    expect(astro?.compute.agentEnv?.['REST_PORT']).toBeUndefined();
    // And each agent env carries only ITS game's webhook (per-channel announcements).
    const pal = config.games.get('chan-pal');
    expect(pal?.compute.agentEnv?.['DISCORD_CHANNEL_WEBHOOK_URL']).toBeUndefined();
  });

  it('honours the group overrides (instance name, image, ports, grace, autosave, server name)', () => {
    const config = loadConfig({
      ...required,
      ...astroneer,
      ASTRONEER_INSTANCE_NAME: 'astro-2',
      ASTRONEER_IMAGE: 'repo/astro:pinned',
      ASTRONEER_SERVER_NAME: 'LPC Astroneer',
      ASTRONEER_GAME_PORT: '8888',
      ASTRONEER_CONSOLE_PORT: '4321',
      ASTRONEER_EMBER_GRACE_MS: '600000',
      ASTRONEER_AUTO_SAVE_INTERVAL_S: '120',
    });
    const astro = config.games.get('chan-astro');
    expect(astro?.instanceName).toBe('astro-2');
    expect(astro?.spec.image).toBe('repo/astro:pinned');
    expect(astro?.spec.env['ASTRO_SERVER_NAME']).toBe('LPC Astroneer');
    expect(astro?.spec.env['ASTRO_SERVER_PORT']).toBe('8888');
    expect(astro?.spec.env['ASTRO_SERVER_AUTO_SAVE_INTERVAL']).toBe('120');
    expect(astro?.spec.ports).toEqual([{ port: 8888, protocol: 'udp' }]);
    expect(astro?.compute.agentEnv).toMatchObject({ CONSOLE_PORT: '4321', EMBER_GRACE_MS: '600000' });
  });

  it('refuses a half-set group: ANY member present makes the no-default members mandatory', () => {
    // A single optional member set is already a group.
    expect(() => loadConfig({ ...required, ASTRONEER_IMAGE: 'repo/astro:1' })).toThrow(/ASTRONEER_CHANNEL_ID is required/);
    // Each required member is individually enforced.
    for (const key of [
      'ASTRONEER_CHANNEL_ID',
      'ASTRONEER_OWNER_NAME',
      'ASTRONEER_SERVER_PASSWORD',
      'ASTRONEER_CONSOLE_PASSWORD',
      'ASTRONEER_AGENT_IMAGE',
    ]) {
      const env: Record<string, string | undefined> = { ...required, ...astroneer };
      delete env[key];
      expect(() => loadConfig(env), `missing ${key}`).toThrow(new RegExp(`${key} is required`));
    }
  });

  it('keeps the palworld wildcard when only astroneer is channel-bound (any other channel -> palworld)', () => {
    const config = loadConfig({ ...required, ...astroneer });
    expect(config.anyChannelGame?.instanceName).toBe('palworld');
    expect(config.games.size).toBe(1);
    expect(config.games.get('chan-astro')?.instanceName).toBe('astroneer');
  });
});
