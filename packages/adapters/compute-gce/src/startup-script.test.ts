import { describe, expect, it } from 'vitest';
import type { ComputeSpec } from '@bonfire/core';
import { buildStartupScript } from './startup-script.js';

const spec = (over: Partial<ComputeSpec> = {}): ComputeSpec => ({
  name: 'srv',
  image: 'img:1',
  env: {},
  ports: [],
  volumes: [],
  ...over,
});

// Decodes the base64 env-file blob the script embeds, so we can assert the container env WITHOUT
// executing a shell — the whole point of delivering env out-of-band (no inline `-e K=V` to escape).
function decodeEnvFile(script: string): string {
  const m = script.match(/echo '([A-Za-z0-9+/=]*)' \| base64 -d/);
  if (m === null) throw new Error('no base64 env-file blob found in script');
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

  it('defaults the mount to /data, or honours the spec volume mountPath', () => {
    expect(buildStartupScript(spec())).toContain('"$MNT":/data');
    expect(buildStartupScript(spec({ volumes: [{ name: 'd', mountPath: '/game' }] }))).toContain('"$MNT":/game');
  });

  it('handles an empty env (empty env-file blob)', () => {
    expect(decodeEnvFile(buildStartupScript(spec({ env: {} })))).toBe('');
  });
});
