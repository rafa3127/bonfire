// hibernate / coldStore / wake — operator use-cases that decouple state durability from compute
// lifecycle (ADR 0006). They orchestrate game + compute + archive in a consistent order, OUTSIDE the
// state machine (`reduce` is untouched): hibernate archives the world to cold storage and destroys the
// compute (near-zero idle cost); coldStore is hibernate's tail for an already-stopped server (ADR 0013
// D4); wake recreates it and restores the world. The order matters — archiving only ever happens
// against a stopped server, so the save is never captured mid-write.

import type { ArchivePort } from '../ports/archive.js';
import type { ComputeHandle, ComputePort } from '../ports/compute.js';
import type { GameServerPort } from '../ports/game.js';
import type { RuntimeContext } from './execute-commands.js';

export interface HibernationPorts {
  compute: ComputePort;
  game: GameServerPort;
  archive: ArchivePort;
}

// The cold tail needs no game: archiving only ever touches a stopped server.
export interface ColdStorePorts {
  compute: ComputePort;
  archive: ArchivePort;
}

// coldStore — archive an ALREADY-STOPPED server's world to cold storage, then delete its compute. The
// tail shared by `hibernate` (after it saves a live server) and the watchdog's idle-hibernate (ADR 0013
// D4), which acts on a VM the in-VM agent has already saved + stopped — so there is NO game save here.
// powerOff stays as a defensive, idempotent guard that nothing is writing before we read the disk.
export async function coldStore(
  ports: ColdStorePorts,
  ctx: RuntimeContext,
  opts: { archiveId: string },
): Promise<RuntimeContext> {
  const handle = requireHandle(ctx);
  await ports.compute.powerOff(handle); // ensure no writer (idempotent if already stopped)
  const blob = await ports.compute.exportState(handle); // read the save off the disk
  await ports.archive.save(opts.archiveId, blob); // to cheap, durable storage
  await ports.compute.destroy(handle); // delete compute + disk
  return { spec: ctx.spec }; // handle dropped: nothing is provisioned anymore
}

// Save → coldStore (stop → export → archive → destroy). Returns a context with no handle. The handle is
// checked up front so a missing one fails BEFORE the save runs (no effect on a half-applied hibernate).
export async function hibernate(
  ports: HibernationPorts,
  ctx: RuntimeContext,
  opts: { archiveId: string; graceSeconds: number },
): Promise<RuntimeContext> {
  requireHandle(ctx); // fail fast: never save if there is nothing to hibernate
  await ports.game.saveAndShutdown({ graceSeconds: opts.graceSeconds }); // flush the world to disk
  return coldStore(ports, ctx, { archiveId: opts.archiveId });
}

// Load → provision → import → powerOn. Returns a context carrying the fresh handle. The archive is
// opened FIRST (ADR 0006 amendment): a missing archive must fail before anything is provisioned —
// cloud compute starts billing (and booting) on creation, so provision-then-load left an orphaned,
// RUNNING machine behind every failed wake. Same fail-fast stance as hibernate's handle check.
export async function wake(
  ports: HibernationPorts,
  ctx: RuntimeContext,
  opts: { archiveId: string },
): Promise<RuntimeContext> {
  const blob = await ports.archive.load(opts.archiveId);
  const handle = await ports.compute.provision(ctx.spec);
  await ports.compute.importState(handle, blob); // restore before powering on
  await ports.compute.powerOn(handle);
  return { ...ctx, handle };
}

function requireHandle(ctx: RuntimeContext): ComputeHandle {
  if (ctx.handle === undefined) {
    throw new Error('requires a provisioned handle, but none exists');
  }
  return ctx.handle;
}
