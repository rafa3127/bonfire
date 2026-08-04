// GceCompute — ComputePort over Google Compute Engine (ADR 0008/0009). Thin I/O glue over
// @google-cloud/compute: the pure shape logic lives in ./mapping and ./reader-worker (unit-tested);
// this class is verified by the contract battery in gce-compute.integration.test.ts (requires a real
// project — creates billable VMs). Lifecycle (provision/powerOn/powerOff/getState/destroy) is
// increment 1; exportState/importState (the ephemeral-reader persistence, ADR 0009) is increment 2.
//
// Provision model (ADR 0008 D1/D2): a Container-Optimized OS VM with a separate, non-boot data disk.
// A startup script formats+mounts the data disk and `docker run`s the same container image used
// locally, with host networking (so the game's UDP port is reachable; a tag-targeted firewall rule —
// separate infra — opens it). The data disk holds the whole game install (binaries + world).
//
// Persistence (ADR 0009): the server is stopped at export and pre-powerOn at import, so it cannot tar
// its own disk. export/import detach the data disk, attach it to a short-lived e2-micro reader VM, and
// stream a tar over `gcloud compute ssh`. Bytes flow through StateBlob/ArchivePort — this class never
// touches GCS — so the hexagon holds.

import { spawn, type ChildProcess } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DisksClient, InstancesClient, ZoneOperationsClient, protos } from '@google-cloud/compute';
import type { ComputeHandle, ComputePort, ComputeSpec, ComputeState, StateBlob } from '@bonfire/core';
import { toComputeState } from './mapping.js';
import { DATA_DEVICE, buildStartupScript, type StartupScriptOptions } from './startup-script.js';
import { buildReaderStartupScript, buildExportCommand, buildImportCommand } from './reader-worker.js';
import { tarGuarded } from './tar-guard.js';

type IInstance = protos.google.cloud.compute.v1.IInstance;
type IOperation = protos.google.cloud.compute.v1.IOperation;

const GAME_PORT_LABEL = 'bonfire-game-port'; // carries the primary port through provision -> getState
const DEFAULT_MACHINE_TYPE = 'e2-standard-2'; // 2 vCPU / 8GB; override via config (cost lever)
const DEFAULT_DATA_DISK_GB = 20;
const DEFAULT_BOOT_IMAGE = 'projects/cos-cloud/global/images/family/cos-stable';
export const DEFAULT_NETWORK_TAG = 'bonfire-game'; // firewall rule target tag (UDP game port); doubles as the sweep's server marker
const READER_MOUNT = '/mnt/disks/data'; // where the reader worker mounts the data disk (ADR 0009)
const WORKER_MACHINE = 'e2-micro'; // the reader worker is tiny + short-lived; its cost is negligible

export interface GceComputeOptions {
  project: string;
  zone: string;
  machineType?: string;
  dataDiskSizeGb?: number;
  bootImage?: string;
  networkTag?: string;
  // In-VM idle-watch agent deployed as a sidecar container by the startup script (ADR 0011 D1). When
  // unset, no agent runs (the game still boots). agentEnv carries its config (REST creds, poll cadence,
  // session tuning); it is delivered via a base64 env-file, so secrets ride verbatim and unexposed.
  agentImage?: string;
  agentEnv?: Record<string, string>;
  // The service account the VM runs as (ADR 0011 D2). The in-VM agent authenticates as this SA via ADC,
  // so it should be a least-privilege account (compute.instances.stop + get on itself). When unset, GCE
  // uses the project's default compute SA — convenient for a smoke test, but NOT least-privilege.
  serviceAccountEmail?: string;
  // Full id of the self-stop role (e.g. projects/<p>/roles/bonfireVmSelfStop). When set together with
  // serviceAccountEmail, provision BINDS it on the fresh instance so the agent can stop its own VM.
  // Instance IAM dies with the instance, so this must happen on EVERY provision — it was a manual
  // runbook step until the live run showed it silently regressing on each destroy+kindle (the agent's
  // self-stop then fails and the game churns through save/shutdown/relaunch forever).
  selfStopRoleId?: string;
  // Injectable clients (tests / custom auth); default to ADC-based clients.
  instances?: InstancesClient;
  disks?: DisksClient;
  zoneOperations?: ZoneOperationsClient;
}

export class GceCompute implements ComputePort {
  private readonly project: string;
  private readonly zone: string;
  private readonly machineType: string;
  private readonly dataDiskSizeGb: number;
  private readonly bootImage: string;
  private readonly networkTag: string;
  private readonly startupAgent: StartupScriptOptions;
  private readonly serviceAccountEmail: string | undefined;
  private readonly selfStopRoleId: string | undefined;
  private readonly instances: InstancesClient;
  private readonly disks: DisksClient;
  private readonly zoneOps: ZoneOperationsClient;

  constructor(opts: GceComputeOptions) {
    this.project = opts.project;
    this.zone = opts.zone;
    this.machineType = opts.machineType ?? DEFAULT_MACHINE_TYPE;
    this.dataDiskSizeGb = opts.dataDiskSizeGb ?? DEFAULT_DATA_DISK_GB;
    this.bootImage = opts.bootImage ?? DEFAULT_BOOT_IMAGE;
    this.networkTag = opts.networkTag ?? DEFAULT_NETWORK_TAG;
    this.startupAgent = {
      ...(opts.agentImage !== undefined ? { agentImage: opts.agentImage } : {}),
      ...(opts.agentEnv !== undefined ? { agentEnv: opts.agentEnv } : {}),
    };
    this.serviceAccountEmail = opts.serviceAccountEmail;
    this.selfStopRoleId = opts.selfStopRoleId;
    this.instances = opts.instances ?? new InstancesClient();
    this.disks = opts.disks ?? new DisksClient();
    this.zoneOps = opts.zoneOperations ?? new ZoneOperationsClient();
  }

  async provision(spec: ComputeSpec): Promise<ComputeHandle> {
    // Idempotent adopt (ADR 0020): the domain re-emits Provision on every Kindle from DARK, so a
    // re-kindle over an instance an auto-rest left Stopped must adopt it, not fail. `insert` surfaces
    // an existing instance as ALREADY_EXISTS — either at the call or as an op that reaches DONE with
    // that error, so both are funnelled through awaitZoneOp/catch. On adopt we SKIP grantSelfStop: the
    // instance still carries the binding from when it was created (instance IAM outlives nothing else).
    let created = true;
    try {
      const [op] = await this.instances.insert({
        project: this.project,
        zone: this.zone,
        instanceResource: this.toInstanceResource(spec),
      });
      await this.awaitZoneOp(op);
    } catch (err) {
      if (!isAlreadyExists(err)) throw err;
      created = false;
    }
    if (created && this.serviceAccountEmail !== undefined && this.selfStopRoleId !== undefined) {
      await this.grantSelfStop(spec.name, this.selfStopRoleId, this.serviceAccountEmail);
    }
    return { id: spec.name }; // the instance name is the stable handle (zone lives in this adapter)
  }

  // Instance-scoped IAM (ADR 0011 D2): the VM's SA gets stop+get on exactly this instance, granted at
  // provision time because instance IAM does not outlive the instance. Read-modify-write on the policy.
  private async grantSelfStop(instance: string, role: string, email: string): Promise<void> {
    const scope = { project: this.project, zone: this.zone, resource: instance };
    const [policy] = await this.instances.getIamPolicy(scope);
    const bindings = [...(policy.bindings ?? []), { role, members: [`serviceAccount:${email}`] }];
    await this.instances.setIamPolicy({
      ...scope,
      zoneSetPolicyRequestResource: { policy: { ...policy, bindings } },
    });
  }

  async powerOn(handle: ComputeHandle): Promise<void> {
    const [op] = await this.instances.start({ project: this.project, zone: this.zone, instance: handle.id });
    await this.awaitZoneOp(op);
  }

  async powerOff(handle: ComputeHandle): Promise<void> {
    // GCE has a single stop (a clean ACPI shutdown); there is no separate kill, so the port's `forced`
    // flag is moot and intentionally ignored. Idempotent: stopping an already-stopped/absent instance
    // is treated as a no-op.
    try {
      const [op] = await this.instances.stop({ project: this.project, zone: this.zone, instance: handle.id });
      await this.awaitZoneOp(op);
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
      await this.awaitZoneOp(op);
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
    try {
      const [op] = await this.disks.delete({ project: this.project, zone: this.zone, disk: dataDiskName(handle.id) });
      await this.awaitZoneOp(op);
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }

  // ADR 0009 — read the save off the (stopped) server's data disk via a short-lived reader VM. Detach
  // the disk, attach it to an e2-micro mounting it read-only, and stream a tar out over SSH. The
  // returned blob tears the worker down when fully consumed (or on error); the disk is left detached so
  // the caller's destroy() removes it.
  async exportState(handle: ComputeHandle): Promise<StateBlob> {
    const disk = dataDiskName(handle.id);
    await this.powerOff(handle); // idempotent; a disk cannot be safely detached from a live, mounting VM
    await this.detachData(handle.id);
    const worker = readerName(handle.id);
    await this.provisionReader(worker, disk, 'export');
    await this.warmSsh(worker);
    // Wait for the startup-script mount, then tar the volume's contents to stdout (buildExportCommand:
    // contents at the tar root, uncompressed for a byte-exact round-trip — ADR 0009/0021).
    // tarGuarded: the blob is about to become the world's only copy — refuse to hand out a stream
    // whose first block is not a tar header (see tar-guard.ts for the live defect this guards).
    const command = buildExportCommand(READER_MOUNT);
    return tarGuarded(streamThenCleanup(this.sshSpawn(worker, command), () => this.destroyWorker(worker)));
  }

  // ADR 0009 — restore a blob onto the freshly-provisioned (unformatted) data disk before powerOn. Same
  // reader VM, mounting read-write (formatting if empty); extract the tar from stdin, tear the worker
  // down, then reattach the populated disk so the server boots from it.
  async importState(handle: ComputeHandle, data: StateBlob): Promise<void> {
    const disk = dataDiskName(handle.id);
    await this.powerOff(handle); // idempotent; detach the fresh disk only once the VM has released it
    await this.detachData(handle.id);
    const worker = readerName(handle.id);
    await this.provisionReader(worker, disk, 'import');
    try {
      await this.warmSsh(worker);
      // Extract the archive onto the disk, then un-nest a Docker-origin wrapper directory so the layout
      // is canonical regardless of which adapter produced the archive (buildImportCommand — ADR 0021).
      const command = buildImportCommand(READER_MOUNT);
      await pipeToChild(data, this.sshSpawn(worker, command));
    } finally {
      await this.destroyWorker(worker);
    }
    await this.attachData(handle.id, disk); // reattach the populated disk so the server boots from it
  }

  private async detachData(instance: string): Promise<void> {
    try {
      const [op] = await this.instances.detachDisk({
        project: this.project,
        zone: this.zone,
        instance,
        deviceName: DATA_DEVICE,
      });
      await this.awaitZoneOp(op);
    } catch (err) {
      // Already detached -> proceed. A half-failed export leaves the disk detached (by design, for
      // destroy); without this, every RETRY of the hibernate then died at detach with INVALID_USAGE
      // "No attached disk" instead of resuming (found live: the watchdog's 14:00/14:15 sweeps).
      if (!String(err instanceof Error ? err.message : err).includes('No attached disk')) throw err;
    }
  }

  private async attachData(instance: string, disk: string): Promise<void> {
    const [op] = await this.instances.attachDisk({
      project: this.project,
      zone: this.zone,
      instance,
      attachedDiskResource: { source: this.diskLink(disk), deviceName: DATA_DEVICE, boot: false, autoDelete: false },
    });
    await this.awaitZoneOp(op);
  }

  // A short-lived e2-micro with the EXISTING data disk attached (autoDelete:false: deleting the worker
  // must never delete the world) and the reader startup script that mounts it.
  private async provisionReader(name: string, disk: string, mode: 'export' | 'import'): Promise<void> {
    const startup = buildReaderStartupScript({ deviceName: DATA_DEVICE, mountPath: READER_MOUNT, mode });
    const [op] = await this.instances.insert({
      project: this.project,
      zone: this.zone,
      instanceResource: {
        name,
        machineType: `zones/${this.zone}/machineTypes/${WORKER_MACHINE}`,
        disks: [
          { boot: true, autoDelete: true, initializeParams: { sourceImage: this.bootImage, diskSizeGb: '10' } },
          { boot: false, autoDelete: false, source: this.diskLink(disk), deviceName: DATA_DEVICE },
        ],
        networkInterfaces: [{ accessConfigs: [{ type: 'ONE_TO_ONE_NAT', name: 'External NAT' }] }],
        metadata: { items: [{ key: 'startup-script', value: startup }] },
      },
    });
    await this.awaitZoneOp(op);
  }

  private async destroyWorker(name: string): Promise<void> {
    // The worker's data disk is autoDelete:false, so deleting the worker leaves the disk behind.
    try {
      const [op] = await this.instances.delete({ project: this.project, zone: this.zone, instance: name });
      await this.awaitZoneOp(op);
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }

  private diskLink(disk: string): string {
    return `projects/${this.project}/zones/${this.zone}/disks/${disk}`;
  }

  // `gcloud compute ssh` provisions the key and retries until SSH is reachable. stderr is inherited
  // so gcloud's progress/errors surface. Spawning is platform-split (found live, the batched run's
  // risk #1): shell:true with an args ARRAY concatenates unescaped, so the remote command's `;`/`do`
  // spilled into the local /bin/sh on Cloud Run ("Syntax error: 'do' unexpected") before gcloud ever
  // ran. POSIX spawns gcloud directly, args verbatim, no shell. Windows needs a shell (gcloud is a
  // .cmd, which Node refuses to spawn shell-less), so it gets ONE pre-quoted line — safe because the
  // reader-worker commands carry no double quotes.
  private sshSpawn(worker: string, command: string): ChildProcess {
    const stdio = ['pipe', 'pipe', 'inherit'] as const;
    if (process.platform !== 'win32') {
      return spawn(
        'gcloud',
        ['compute', 'ssh', worker, '--zone', this.zone, '--project', this.project, '--command', command, '--quiet'],
        { stdio: [...stdio] },
      );
    }
    const line = `gcloud compute ssh ${worker} --zone ${this.zone} --project ${this.project} --command "${command}" --quiet`;
    return spawn(line, { shell: true, stdio: [...stdio] });
  }

  // A throwaway ssh (`true`) run BEFORE any streaming ssh. gcloud's first connection does keygen,
  // metadata propagation and reachability retries — and ssh-keygen chats on STDOUT (found live
  // 2026-07-09: on a fresh Cloud Run instance that chatter became the first 532 bytes of the lpc
  // world archive). The warm-up absorbs all of it in a child whose stdout is nobody's data, so the
  // streaming spawn that follows connects instantly and emits tar bytes only.
  private async warmSsh(worker: string): Promise<void> {
    const child = this.sshSpawn(worker, 'true');
    child.stdout?.resume(); // discard the chatter
    await exitOk(child);
  }

  // The mutating calls (insert/start/stop/delete) are TYPED as returning a gax `LROperation` (which
  // would have `.promise()`), but @google-cloud/compute's REST transport actually returns a bare
  // zonal `IOperation` data object at runtime — calling `.promise()` on it throws. So accept the op as
  // `unknown` and drive it to completion by long-polling ZoneOperations.wait (server-side blocking,
  // not a busy loop) until DONE. All this adapter's mutations are zonal operations.
  private async awaitZoneOp(op: unknown): Promise<void> {
    let current = op as IOperation;
    while (current.status !== 'DONE') {
      [current] = await this.zoneOps.wait({
        operation: current.name ?? null,
        project: this.project,
        zone: this.zone,
      });
    }
    // A zonal op can reach DONE *with* an error (e.g. the instance was never created). Surfacing it is
    // mandatory — otherwise provision "succeeds" silently and the next call hits a missing resource.
    if (current.error?.errors?.length) {
      const detail = current.error.errors.map((e) => `${e.code ?? '?'}: ${e.message ?? ''}`).join('; ');
      throw new Error(`GCE operation ${current.name ?? '(unnamed)'} failed: ${detail}`);
    }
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
      // Run as the least-privilege SA (ADR 0011 D2) so the in-VM agent's ADC inherits only stop+get.
      // cloud-platform scope is the modern default; the SA's IAM roles — not the scope — gate what it can do.
      ...(this.serviceAccountEmail !== undefined
        ? { serviceAccounts: [{ email: this.serviceAccountEmail, scopes: ['https://www.googleapis.com/auth/cloud-platform'] }] }
        : {}),
      ...(port !== undefined ? { labels: { [GAME_PORT_LABEL]: String(port) } } : {}),
      metadata: { items: [{ key: 'startup-script', value: buildStartupScript(spec, this.startupAgent) }] },
    };
  }

}

// The data disk is named after the instance so destroy/export can address it without extra state.
function dataDiskName(instanceName: string): string {
  return `${instanceName}-data`;
}

// The reader worker is named off the server so teardown needs no extra state (ADR 0009).
function readerName(instanceName: string): string {
  return `${instanceName}-reader`;
}

// Yield the SSH child's stdout as the StateBlob, then ALWAYS tear the worker down — success or error —
// via the generator's finally, so even an abandoned/half-read export cleans up. The exit listeners are
// attached synchronously (before the body runs) so a fast `close` is never missed.
function streamThenCleanup(child: ChildProcess, cleanup: () => Promise<void>): StateBlob {
  if (child.stdout === null) throw new Error('GceCompute: ssh child has no stdout');
  const stdout = child.stdout;
  const exit = exitOk(child);
  return (async function* (): AsyncGenerator<Uint8Array> {
    try {
      for await (const chunk of stdout) yield chunk as Uint8Array;
      await exit;
    } finally {
      await cleanup();
    }
  })();
}

// Pipe the blob into the SSH child's stdin and wait for a clean exit (tar extract). A broken pipe
// (EPIPE / premature close) means the child died under us — its exit error names the cause (the
// remote command's exit code); any OTHER pipeline error (e.g. the source blob failing mid-read) is
// itself the cause and must not be masked by the exit code the dying child then produces.
async function pipeToChild(data: StateBlob, child: ChildProcess): Promise<void> {
  if (child.stdin === null) throw new Error('GceCompute: ssh child has no stdin');
  const exit = exitOk(child);
  try {
    await pipeline(Readable.from(data), child.stdin);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EPIPE' || code === 'ERR_STREAM_PREMATURE_CLOSE') await exit; // throws the real cause
    throw err;
  }
  await exit;
}

// Resolve when the child exits 0; reject on spawn error or a non-zero exit code. The rejection is
// pre-handled (a no-op catch on a separate branch): the promise is created before it is awaited, and
// a child dying in that window otherwise crashes the whole process as an unhandled rejection — found
// live 2026-07-09: a failed remote tar rejected `exit` while pipeToChild was still in pipeline(),
// Node killed the Cloud Run instance, and every finally-cleanup (reader teardown) was skipped.
function exitOk(child: ChildProcess): Promise<void> {
  const exit = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`gcloud ssh exited with code ${code ?? 'null'}`));
    });
  });
  exit.catch(() => {}); // mark handled; awaiting `exit` later still rejects normally
  return exit;
}

// host:port the workload is reachable at, or undefined: the external IP off the first NIC, joined with
// the primary game port carried in a label at provision time. A stopped instance has no external IP.
function addressOf(instance: IInstance): string | undefined {
  const natIP = instance.networkInterfaces?.[0]?.accessConfigs?.[0]?.natIP ?? undefined;
  const port = instance.labels?.[GAME_PORT_LABEL];
  if (natIP === undefined || port === undefined) return undefined;
  return `${natIP}:${port}`;
}

// gRPC NOT_FOUND (code 5) — the instance/disk is already gone. Keeps destroy/powerOff idempotent.
function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 5;
}

// The instance name is already taken — an auto-rest left it Stopped. Surfaced two ways depending on
// whether the SDK rejects the call or the operation reaches DONE with the error, so match the gRPC
// ALREADY_EXISTS code (6) OR the message awaitZoneOp raises. Keeps provision idempotent (ADR 0020).
function isAlreadyExists(err: unknown): boolean {
  if (typeof err === 'object' && err !== null && (err as { code?: number }).code === 6) return true;
  return String(err instanceof Error ? err.message : err)
    .toLowerCase()
    .includes('already exists');
}
