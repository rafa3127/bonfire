// Pure builder for the COS VM startup script (ADR 0008 D1/D2). No SDK import, so it stays decoupled
// from @google-cloud/compute and 100% unit-testable + in the coverage gate (mirrors mapping.ts). The
// adapter embeds the returned string as the instance's `startup-script` metadata.
//
// What the script does: format (first use) + mount the separate data disk, then `docker run` the same
// container image used locally with host networking (so the game's UDP port is reachable; a
// tag-targeted firewall rule — separate infra — opens it). Self-healing per ADR 0008 D2: the image's
// own entrypoint fetches the game binaries if the volume is empty, so this works for both whole-volume
// and world-only archives.
//
// Env hardening: container env is delivered through a base64-encoded `--env-file`, NOT inline `-e K=V`
// flags. The base64 blob is `[A-Za-z0-9+/=]` only — zero shell metacharacters — so embedding it is
// injection-proof for ANY value (an admin password with quotes/`$`/spaces/backticks rides verbatim).
// Encoding happens here (pure), so correctness is provable by string assertion without running a
// shell. Bonus: secrets never appear in `ps` or the instance's startup-script metadata in the clear.

import type { ComputeSpec } from '@bonfire/core';

// deviceName attached at provision time -> /dev/disk/by-id/google-<DATA_DEVICE> on the guest. Shared
// with the adapter's disk config so the two ends of the mapping reference one constant.
export const DATA_DEVICE = 'bonfire-data';

const ENV_FILE = '/run/bonfire.env'; // tmpfs; ephemeral, not persisted to the data disk
const AGENT_ENV_FILE = '/run/bonfire-agent.env'; // separate env-file for the idle-watch sidecar (ADR 0011)

// The in-VM idle-watch agent, deployed as a sidecar container alongside the game (ADR 0011 D1). When
// omitted, no agent runs (the game still does — e.g. a smoke test); when set, the agent watches the
// local server and self-stops the VM on idle. Its env (REST creds, poll cadence, session tuning) is
// delivered the same injection-proof way as the game's.
export interface StartupScriptOptions {
  agentImage?: string;
  agentEnv?: Record<string, string>;
}

// docker `--env-file` format: one KEY=VALUE per line, the value taken literally to end of line (no
// quote processing). A value containing a newline is unsupported by the format itself — out of scope.
function envFileContents(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function b64(env: Record<string, string>): string {
  return Buffer.from(envFileContents(env), 'utf8').toString('base64');
}

export function buildStartupScript(spec: ComputeSpec, opts: StartupScriptOptions = {}): string {
  const mountPath = spec.volumes[0]?.mountPath ?? '/data';
  const lines = [
    '#!/bin/bash',
    'set -euo pipefail',
    `DISK=/dev/disk/by-id/google-${DATA_DEVICE}`,
    'MNT=/mnt/disks/data',
    'mkdir -p "$MNT"',
    'if ! blkid "$DISK" >/dev/null 2>&1; then mkfs.ext4 -F "$DISK"; fi',
    'mount -o discard,defaults "$DISK" "$MNT"',
    `echo '${b64(spec.env)}' | base64 -d > ${ENV_FILE}`,
    `docker run -d --name ${spec.name} --restart=always --network host --env-file ${ENV_FILE} -v "$MNT":${mountPath} ${spec.image}`,
  ];
  // The agent needs host networking too: it reaches the game's REST API on 127.0.0.1 and the metadata
  // server (self-identify + ADC). --restart=on-failure: a crash retries, a clean exit does not loop.
  if (opts.agentImage !== undefined) {
    lines.push(`echo '${b64(opts.agentEnv ?? {})}' | base64 -d > ${AGENT_ENV_FILE}`);
    lines.push(
      `docker run -d --name ${spec.name}-agent --restart=on-failure --network host --env-file ${AGENT_ENV_FILE} ${opts.agentImage}`,
    );
  }
  return lines.join('\n');
}
