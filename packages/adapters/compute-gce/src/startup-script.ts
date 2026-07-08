// Pure builder for the COS VM startup script (ADR 0008 D1/D2). No SDK import, so it stays decoupled
// from @google-cloud/compute and 100% unit-testable + in the coverage gate (mirrors mapping.ts). The
// adapter embeds the returned string as the instance's `startup-script` metadata.
//
// What the script does: format (first use) + mount the separate data disk, open the HOST firewall for
// the spec's UDP ports, then `docker run` the same container image used locally with host networking.
// TWO firewalls stand between a player and the game: the GCP fabric rule (tag-targeted, separate
// infra) and COS's own iptables — and the host one must be opened here. Self-healing per ADR 0008 D2: the image's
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
    // The VM's public address only exists at runtime (ephemeral IP, ADR 0008 D3), so provision-time
    // env cannot carry it. Game-server images announce it to their lobby/browser as PUBLIC_IP —
    // found live: with it empty, the server LISTS publicly but every join times out (the lobby has
    // no address to hand out). Appended at boot from the metadata server, after the base64 env.
    // printf with a LEADING newline: the decoded env-file has no trailing one, and a bare `echo >>`
    // glued PUBLIC_IP onto its last line, silently corrupting both vars (also found live).
    `printf '\\nPUBLIC_IP=%s\\n' "$(curl -s -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)" >> ${ENV_FILE}`,
    // COS ships a HOST firewall with `INPUT DROP` that only accepts lo/ICMP/established/tcp:22 — and
    // with --network host docker adds no rules, so every inbound game packet died INSIDE the VM while
    // the GCP fabric rule was open (found live, closing weeks of listed-but-unjoinable: tcpdump taps
    // BEFORE netfilter, so captures showed the joins "arriving unanswered" on a port nothing could
    // reach). Open exactly the spec's UDP surface; TCP (REST/RCON) stays host-closed on the ADR 0011
    // posture. `-I` not `-A`: prepend, so no later rule can shadow these.
    ...spec.ports
      .filter((p) => p.protocol === 'udp')
      .map((p) => `iptables -I INPUT -p udp --dport ${p.port} -j ACCEPT`),
    // A warm boot (stop -> start of a rested VM — the normal re-kindle path) still has the previous
    // boot's containers on the boot disk: docker's restart policy revives the game with its ORIGINAL
    // env — the PREVIOUS ephemeral PUBLIC_IP — and the name conflict then kills this whole script
    // under `set -e` (found live: exit 125; the EOS patch and the agent run never execute). Container
    // env is fixed at creation, so re-create rather than reuse: it is the only way the fresh address
    // reaches the game. `|| true`: the first boot has nothing to remove.
    `docker rm -f ${spec.name} 2>/dev/null || true`,
    `docker run -d --name ${spec.name} --restart=always --network host --env-file ${ENV_FILE} -v "$MNT":${mountPath} ${spec.image}`,
  ];
  // No extra EOS launch arg: the crossplay experiment that patched -EpicApp=PalServer into the
  // image's start.sh was disproven — upstream replaced that flag with -publiclobby in server 1.5.0
  // (thijsvanloef/palworld-server-docker#460), which the image already passes via COMMUNITY=true.

  // The agent needs host networking too: it reaches the game's REST API on 127.0.0.1 and the metadata
  // server (self-identify + ADC). --restart=on-failure: a crash retries, a clean exit does not loop.
  if (opts.agentImage !== undefined) {
    const registry = registryHostOf(opts.agentImage);
    if (registry !== null) {
      // COS's docker sends NO credentials by itself: an Artifact Registry pull is anonymous and 403s
      // (found live in the batched run — the game image on Docker Hub never needed this). COS ships
      // docker-credential-gcr; wire docker to the VM service account's tokens for this registry.
      // DOCKER_CONFIG must point at the stateful partition: COS's root filesystem is read-only, so
      // the default $HOME/.docker write fails and kills the whole script (also found live).
      lines.push('export DOCKER_CONFIG=/var/lib/bonfire-docker');
      lines.push('mkdir -p "$DOCKER_CONFIG"');
      lines.push(`docker-credential-gcr configure-docker --registries=${registry}`);
    }
    lines.push(`echo '${b64(opts.agentEnv ?? {})}' | base64 -d > ${AGENT_ENV_FILE}`);
    // Same warm-boot re-create as the game container (and --restart=on-failure does not even
    // guarantee docker revives the old agent on boot — a clean-exited one stays down).
    lines.push(`docker rm -f ${spec.name}-agent 2>/dev/null || true`);
    lines.push(
      `docker run -d --name ${spec.name}-agent --restart=on-failure --network host --env-file ${AGENT_ENV_FILE} ${opts.agentImage}`,
    );
  }
  return lines.join('\n');
}

// The host part of an image ref when it is registry-qualified (first segment carries a dot, e.g.
// us-east1-docker.pkg.dev/p/r/agent:1). Docker-Hub-style refs (thijsvanloef/...) yield null: the
// default registry allows anonymous pulls and docker-credential-gcr has no business there. `indexOf`
// (not split) so there is no unreachable `?? fallback` branch for the 100% gate.
function registryHostOf(image: string): string | null {
  const slash = image.indexOf('/');
  const host = slash === -1 ? image : image.slice(0, slash);
  return host.includes('.') ? host : null;
}
