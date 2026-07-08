import { describe, expect, it } from 'vitest';
import type { ComputeSpec } from '@bonfire/core';
import { buildStartupScript } from './startup-script.js';

const AGENT_ENV_FILE_PATH = '/run/bonfire-agent.env';

const spec = (over: Partial<ComputeSpec> = {}): ComputeSpec => ({
  name: 'srv',
  image: 'img:1',
  env: {},
  ports: [],
  volumes: [],
  ...over,
});

// Decodes the Nth base64 env-file blob the script embeds (0 = the game env, 1 = the agent env), so we
// can assert each container's env WITHOUT executing a shell — the point of delivering env out-of-band.
function decodeEnvFile(script: string, index = 0): string {
  const blobs = [...script.matchAll(/echo '([A-Za-z0-9+/=]*)' \| base64 -d/g)];
  const m = blobs[index];
  if (m === undefined) throw new Error(`no base64 env-file blob #${index} found in script`);
  return Buffer.from(m[1], 'base64').toString('utf8');
}

describe('buildStartupScript (GCE)', () => {
  it('carries env values verbatim via a base64 --env-file, immune to shell metacharacters', () => {
    // A password with single quotes, double quotes, $, backtick and spaces — the inline `-e K='v'`
    // form would break the shell here. The base64 blob is [A-Za-z0-9+/=] only, so it cannot.
    const env = { ADMIN_PASSWORD: `p'a$$"w \`x y`, RCON: 'on' };
    const script = buildStartupScript(spec({ env }));

    expect(script).toContain('--env-file');
    expect(script).not.toMatch(/-e ADMIN_PASSWORD/); // no inline injection surface
    expect(decodeEnvFile(script)).toBe(`ADMIN_PASSWORD=p'a$$"w \`x y\nRCON=on`);
  });

  it('appends the runtime PUBLIC_IP (metadata server) to the game env AFTER the baked env, BEFORE the run', () => {
    const script = buildStartupScript(spec());
    const bakedAt = script.indexOf("| base64 -d > /run/bonfire.env");
    const publicIpAt = script.indexOf(
      "printf '\\nPUBLIC_IP=%s\\n' \"$(curl -s -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)\" >> /run/bonfire.env",
    );
    const runAt = script.indexOf('docker run -d --name srv ');
    expect(publicIpAt).toBeGreaterThan(bakedAt); // append, never overwrite the baked env
    expect(runAt).toBeGreaterThan(publicIpAt); // the game must boot with the address already present
    // The LEADING newline is load-bearing: the decoded env-file has no trailing one, and a bare
    // echo-append glued PUBLIC_IP onto its last line, corrupting both vars (found live).
    expect(script).toContain("printf '\\nPUBLIC_IP=%s\\n'");
  });

  it('re-creates (never reuses) both containers on every boot, tolerating their absence', () => {
    // A warm boot still has the previous boot's containers: docker revives the game with the OLD
    // ephemeral PUBLIC_IP baked into its env, and the name conflict kills the script under `set -e`
    // (found live: exit 125). Env is fixed at container creation — only a fresh run carries the new IP.
    const script = buildStartupScript(spec(), { agentImage: 'agent:1' });
    const gameRmAt = script.indexOf('docker rm -f srv 2>/dev/null || true');
    const gameRunAt = script.indexOf('docker run -d --name srv --restart=always');
    const agentRmAt = script.indexOf('docker rm -f srv-agent 2>/dev/null || true');
    const agentRunAt = script.indexOf('docker run -d --name srv-agent');
    expect(gameRmAt).toBeGreaterThan(-1);
    expect(gameRunAt).toBeGreaterThan(gameRmAt);
    expect(agentRmAt).toBeGreaterThan(gameRunAt); // the game's rm must not touch the agent, nor vice versa
    expect(agentRunAt).toBeGreaterThan(agentRmAt);
  });

  it('passes no EOS launch-arg patch (the -EpicApp experiment was disproven: superseded by -publiclobby)', () => {
    expect(buildStartupScript(spec(), { agentImage: 'agent:1' })).not.toContain('EpicApp');
  });

  it('opens the HOST firewall for each UDP port in the spec, before the game runs (COS defaults INPUT DROP)', () => {
    // Two firewalls stand between a player and the game; the GCP rule alone left every join dying
    // inside the VM (found live). UDP only: REST/RCON stay host-closed per the ADR 0011 posture.
    const script = buildStartupScript(
      spec({
        ports: [
          { port: 8211, protocol: 'udp' },
          { port: 27015, protocol: 'udp' },
          { port: 25575, protocol: 'tcp' },
        ],
      }),
    );
    const gameAcceptAt = script.indexOf('iptables -I INPUT -p udp --dport 8211 -j ACCEPT');
    const queryAcceptAt = script.indexOf('iptables -I INPUT -p udp --dport 27015 -j ACCEPT');
    const runAt = script.indexOf('docker run -d --name srv ');
    expect(gameAcceptAt).toBeGreaterThan(-1);
    expect(queryAcceptAt).toBeGreaterThan(-1);
    expect(runAt).toBeGreaterThan(Math.max(gameAcceptAt, queryAcceptAt));
    expect(script).not.toContain('--dport 25575'); // tcp stays host-closed
  });

  it('opens no host-firewall port when the spec declares no UDP', () => {
    expect(buildStartupScript(spec({ ports: [{ port: 25575, protocol: 'tcp' }] }))).not.toContain('iptables');
  });

  it('defaults the mount to /data, or honours the spec volume mountPath', () => {
    expect(buildStartupScript(spec())).toContain('"$MNT":/data');
    expect(buildStartupScript(spec({ volumes: [{ name: 'd', mountPath: '/game' }] }))).toContain('"$MNT":/game');
  });

  it('handles an empty env (empty env-file blob)', () => {
    expect(decodeEnvFile(buildStartupScript(spec({ env: {} })))).toBe('');
  });

  it('does not launch an agent sidecar by default', () => {
    const script = buildStartupScript(spec());
    expect(script).not.toContain('-agent');
    expect(script).not.toContain(AGENT_ENV_FILE_PATH);
  });

  it('launches the agent sidecar when an image is given, with its own injection-proof env-file', () => {
    const agentEnv = { ADMIN_PASSWORD: `p'a$$"w`, REST_PORT: '8212', POLL_INTERVAL_MS: '30000' };
    const script = buildStartupScript(spec({ name: 'srv', image: 'game:1' }), {
      agentImage: 'us-docker.pkg.dev/proj/bonfire/agent:1',
      agentEnv,
    });

    // Game container still launched first.
    expect(script).toContain('docker run -d --name srv --restart=always');
    // Agent sidecar: host networking (localhost REST + metadata), on-failure restart, its own env-file.
    expect(script).toContain(
      `docker run -d --name srv-agent --restart=on-failure --network host --env-file ${AGENT_ENV_FILE_PATH} us-docker.pkg.dev/proj/bonfire/agent:1`,
    );
    // The agent env rides verbatim in the SECOND blob, untouched by shell metacharacters.
    expect(decodeEnvFile(script, 1)).toBe(`ADMIN_PASSWORD=p'a$$"w\nREST_PORT=8212\nPOLL_INTERVAL_MS=30000`);
  });

  it('launches the agent with an empty env-file when no agentEnv is given', () => {
    const script = buildStartupScript(spec(), { agentImage: 'agent:1' });
    expect(script).toContain('--name srv-agent');
    expect(decodeEnvFile(script, 1)).toBe('');
  });

  it('authenticates docker to the agent image registry BEFORE the pull (found live: anonymous AR pulls 403)', () => {
    const script = buildStartupScript(spec(), { agentImage: 'us-east1-docker.pkg.dev/proj/bonfire/agent:1' });
    const configAt = script.indexOf('export DOCKER_CONFIG=/var/lib/bonfire-docker');
    const mkdirAt = script.indexOf('mkdir -p "$DOCKER_CONFIG"');
    const authAt = script.indexOf('docker-credential-gcr configure-docker --registries=us-east1-docker.pkg.dev');
    const runAt = script.indexOf('--name srv-agent');
    // Writable config dir first (COS's root fs is read-only — found live), then auth, then the pull.
    expect(configAt).toBeGreaterThan(-1);
    expect(mkdirAt).toBeGreaterThan(configAt);
    expect(authAt).toBeGreaterThan(mkdirAt);
    expect(runAt).toBeGreaterThan(authAt);
  });

  it('skips registry auth for Docker-Hub-style refs and when there is no agent', () => {
    expect(buildStartupScript(spec(), { agentImage: 'someuser/agent:1' })).not.toContain('docker-credential-gcr');
    expect(buildStartupScript(spec(), { agentImage: 'agent:1' })).not.toContain('docker-credential-gcr');
    expect(buildStartupScript(spec())).not.toContain('docker-credential-gcr');
  });
});
