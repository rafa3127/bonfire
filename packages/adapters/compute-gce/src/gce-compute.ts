// GceCompute — ComputePort over Google Compute Engine (ADR 0008). Thin I/O glue over
// @google-cloud/compute: the pure shape logic lives in ./mapping (unit-tested); this class is verified
// by the contract battery in gce-compute.integration.test.ts (requires a real project — creates a
// billable VM). Increment 1 covers the lifecycle (provision/powerOn/powerOff/getState/destroy);
// exportState/importState (the ephemeral-reader persistence, ADR 0008 D2) land in increment 2.
//
// Provision model (ADR 0008 D1/D2): a Container-Optimized OS VM with a separate, non-boot data disk.
// A startup script formats+mounts the data disk and `docker run`s the same container image used
// locally, with host networking (so the game's UDP port is reachable; a tag-targeted firewall rule —
// separate infra — opens it). The data disk holds the whole game install (binaries + world).

import { DisksClient, InstancesClient, protos } from '@google-cloud/compute';
import type { ComputeHandle, ComputePort, ComputeSpec, ComputeState, StateBlob } from '@bonfire/core';
import { toComputeState } from './mapping.js';

type IInstance = protos.google.cloud.compute.v1.IInstance;

const DATA_DEVICE = 'bonfire-data'; // deviceName -> /dev/disk/by-id/google-bonfire-data on the guest
const GAME_PORT_LABEL = 'bonfire-game-port'; // carries the primary port through provision -> getState
const DEFAULT_MACHINE_TYPE = 'e2-standard-2'; // 2 vCPU / 8GB; override via config (cost lever)
const DEFAULT_DATA_DISK_GB = 20;
const DEFAULT_BOOT_IMAGE = 'projects/cos-cloud/global/images/family/cos-stable';
const DEFAULT_NETWORK_TAG = 'bonfire-game'; // firewall rule target tag (UDP game port)

export interface GceComputeOptions {
  project: string;
  zone: string;
  machineType?: string;
  dataDiskSizeGb?: number;
  bootImage?: string;
  networkTag?: string;
  // Injectable clients (tests / custom auth); default to ADC-based clients.
  instances?: InstancesClient;
  disks?: DisksClient;
}

export class GceCompute implements ComputePort {
  private readonly project: string;
  private readonly zone: string;
  private readonly machineType: string;
  private readonly dataDiskSizeGb: number;
  private readonly bootImage: string;
  private readonly networkTag: string;
  private readonly instances: InstancesClient;
  private readonly disks: DisksClient;

  constructor(opts: GceComputeOptions) {
    this.project = opts.project;
    this.zone = opts.zone;
    this.machineType = opts.machineType ?? DEFAULT_MACHINE_TYPE;
    this.dataDiskSizeGb = opts.dataDiskSizeGb ?? DEFAULT_DATA_DISK_GB;
    this.bootImage = opts.bootImage ?? DEFAULT_BOOT_IMAGE;
    this.networkTag = opts.networkTag ?? DEFAULT_NETWORK_TAG;
    this.instances = opts.instances ?? new InstancesClient();
    this.disks = opts.disks ?? new DisksClient();
  }

  async provision(spec: ComputeSpec): Promise<ComputeHandle> {
    const [op] = await this.instances.insert({
      project: this.project,
      zone: this.zone,
      instanceResource: this.toInstanceResource(spec),
    });
    await op.promise();
    return { id: spec.name }; // the instance name is the stable handle (zone lives in this adapter)
  }

  async powerOn(handle: ComputeHandle): Promise<void> {
    const [op] = await this.instances.start({ project: this.project, zone: this.zone, instance: handle.id });
    await op.promise();
  }

  async powerOff(handle: ComputeHandle): Promise<void> {
    // GCE has a single stop (a clean ACPI shutdown); there is no separate kill, so the port's `forced`
    // flag is moot and intentionally ignored. Idempotent: stopping an already-stopped/absent instance
    // is treated as a no-op.
    try {
      const [op] = await this.instances.stop({ project: this.project, zone: this.zone, instance: handle.id });
      await op.promise();
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }

  async getState(handle: ComputeHandle): Promise<ComputeState> {
    try {
      const [instance] = await this.instances.get({
        project: this.project,
        zone: this.zone,
        instance: handle.id,
      });
      return toComputeState(instance.status ?? undefined, addressOf(instance));
    } catch (err) {
      if (isNotFound(err)) return { tag: 'Absent' };
      throw err;
    }
  }

  async destroy(handle: ComputeHandle): Promise<void> {
    // Delete the instance, then its (non-auto-delete) data disk. Both idempotent: a 404 means it is
    // already gone. This yields true near-zero idle cost (ADR 0008): nothing left but the GCS archive.
    try {
      const [op] = await this.instances.delete({ project: this.project, zone: this.zone, instance: handle.id });
      await op.promise();
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
    try {
      const [op] = await this.disks.delete({ project: this.project, zone: this.zone, disk: dataDiskName(handle.id) });
      await op.promise();
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }

  exportState(handle: ComputeHandle): Promise<StateBlob> {
    throw new Error(`GceCompute.exportState(${handle.id}): not implemented yet (ADR 0008 increment 2 — ephemeral reader)`);
  }

  importState(handle: ComputeHandle): Promise<void> {
    throw new Error(`GceCompute.importState(${handle.id}): not implemented yet (ADR 0008 increment 2 — ephemeral reader)`);
  }

  private toInstanceResource(spec: ComputeSpec): IInstance {
    const port = spec.ports[0]?.port;
    return {
      name: spec.name,
      machineType: `zones/${this.zone}/machineTypes/${this.machineType}`,
      disks: [
        {
          boot: true,
          autoDelete: true, // boot disk is COS-only and disposable; recreated on every provision
          initializeParams: { sourceImage: this.bootImage, diskSizeGb: '10' },
        },
        {
          boot: false,
          autoDelete: false, // the world lives here; destroy deletes it explicitly (detachable for export)
          deviceName: DATA_DEVICE,
          initializeParams: { diskName: dataDiskName(spec.name), diskSizeGb: String(this.dataDiskSizeGb) },
        },
      ],
      networkInterfaces: [{ accessConfigs: [{ type: 'ONE_TO_ONE_NAT', name: 'External NAT' }] }],
      tags: { items: [this.networkTag] },
      ...(port !== undefined ? { labels: { [GAME_PORT_LABEL]: String(port) } } : {}),
      metadata: { items: [{ key: 'startup-script', value: buildStartupScript(spec) }] },
    };
  }

}

// The data disk is named after the instance so destroy/export can address it without extra state.
function dataDiskName(instanceName: string): string {
  return `${instanceName}-data`;
}

// host:port the workload is reachable at, or undefined: the external IP off the first NIC, joined with
// the primary game port carried in a label at provision time. A stopped instance has no external IP.
function addressOf(instance: IInstance): string | undefined {
  const natIP = instance.networkInterfaces?.[0]?.accessConfigs?.[0]?.natIP ?? undefined;
  const port = instance.labels?.[GAME_PORT_LABEL];
  if (natIP === undefined || port === undefined) return undefined;
  return `${natIP}:${port}`;
}

// A COS startup script: mount the data disk (format on first use), then run the container with host
// networking and the world volume bound. Self-healing per ADR 0008 D2: the image's own entrypoint
// fetches the game binaries if the volume is empty, so this works for both whole-volume and world-only
// archives. Env values are single-quoted (assumes no embedded single quotes — hardened later).
function buildStartupScript(spec: ComputeSpec): string {
  const mountPath = spec.volumes[0]?.mountPath ?? '/data';
  const envFlags = Object.entries(spec.env)
    .map(([k, v]) => `-e ${k}='${v}'`)
    .join(' ');
  return [
    '#!/bin/bash',
    'set -euo pipefail',
    `DISK=/dev/disk/by-id/google-${DATA_DEVICE}`,
    'MNT=/mnt/disks/data',
    'mkdir -p "$MNT"',
    'if ! blkid "$DISK" >/dev/null 2>&1; then mkfs.ext4 -F "$DISK"; fi',
    'mount -o discard,defaults "$DISK" "$MNT"',
    `docker run -d --name ${spec.name} --restart=always --network host -v "$MNT":${mountPath} ${envFlags} ${spec.image}`,
  ].join('\n');
}

// gRPC NOT_FOUND (code 5) — the instance/disk is already gone. Keeps destroy/powerOff idempotent.
function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 5;
}
