// hibernate / wake — operator use-cases that decouple state durability from compute lifecycle
// (ADR 0006). They orchestrate game + compute + archive in a consistent order, OUTSIDE the state
// machine (`reduce` is untouched): hibernate archives the world to cold storage and destroys the
// compute (near-zero idle cost); wake recreates it and restores the world. The order matters —
// archiving only ever happens against a stopped server, so the save is never captured mid-write.

import type { ArchivePort } from '../ports/archive.js';
import type { ComputeHandle, ComputePort } from '../ports/compute.js';
import type { GameServerPort } from '../ports/game.js';
import type { RuntimeContext } from './execute-commands.js';

export interface HibernationPorts {
  compute: ComputePort;
  game: GameServerPort;
  archive: ArchivePort;
}

// Save → stop → export → archive → destroy. Returns a context with no handle (the compute is gone).
export async function hibernate(
  ports: HibernationPorts,
  ctx: RuntimeContext,
  opts: { archiveId: string; graceSeconds: number },
): Promise<RuntimeContext> {
  const handle = requireHandle(ctx);
  await ports.game.saveAndShutdown({ graceSeconds: opts.graceSeconds }); // flush the world to disk
  await ports.compute.powerOff(handle); // ensure no writer (idempotent if already stopped)
  const blob = await ports.compute.exportState(handle); // read the save off the disk
  await ports.archive.save(opts.archiveId, blob); // to cheap, durable storage
  await ports.compute.destroy(handle); // delete compute + disk
  return { spec: ctx.spec }; // handle dropped: nothing is provisioned anymore
}

// Provision → load → import → powerOn. Returns a context carrying the fresh handle.
export async function wake(
  ports: HibernationPorts,
  ctx: RuntimeContext,
  opts: { archiveId: string },
): Promise<RuntimeContext> {
  const handle = await ports.compute.provision(ctx.spec);
  const blob = await ports.archive.load(opts.archiveId);
  await ports.compute.importState(handle, blob); // restore before powering on
  await ports.compute.powerOn(handle);
  return { ...ctx, handle };
}

function requireHandle(ctx: RuntimeContext): ComputeHandle {
  if (ctx.handle === undefined) {
    throw new Error('hibernate: requires a provisioned handle, but none exists');
  }
  return ctx.handle;
}
