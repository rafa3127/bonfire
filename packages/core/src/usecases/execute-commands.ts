// executeCommands — the command interpreter (see ADR 0004). `reduce` returns SessionCommand[] but
// does not run them; this use-case maps each command to a single port call, IN ORDER (so a
// SaveAndShutdown always precedes its PowerOff). Infra state (the ComputeHandle) lives in the
// RuntimeContext the shell persists between iterations, never in the pure SessionState.

import type { SessionCommand } from '../domain/session.js';
import type { CommunicationPort } from '../ports/comms.js';
import type { ComputeHandle, ComputePort, ComputeSpec } from '../ports/compute.js';
import type { GameServerPort } from '../ports/game.js';

export interface ExecutorPorts {
  compute: ComputePort;
  game: GameServerPort;
  comms: CommunicationPort;
}

export interface RuntimeContext {
  spec: ComputeSpec; // what to provision (built/validated at the composition root)
  handle?: ComputeHandle; // set once Provision runs; required by PowerOn/PowerOff
}

export async function executeCommands(
  commands: readonly SessionCommand[],
  ports: ExecutorPorts,
  ctx: RuntimeContext,
): Promise<RuntimeContext> {
  let next = ctx;
  for (const command of commands) {
    next = await runOne(command, ports, next);
  }
  return next;
}

async function runOne(
  command: SessionCommand,
  ports: ExecutorPorts,
  ctx: RuntimeContext,
): Promise<RuntimeContext> {
  switch (command.tag) {
    case 'Provision': {
      const handle = await ports.compute.provision(ctx.spec);
      return { ...ctx, handle };
    }
    case 'PowerOn':
      await ports.compute.powerOn(requireHandle(ctx, 'PowerOn'));
      return ctx;
    case 'PowerOff':
      await ports.compute.powerOff(requireHandle(ctx, 'PowerOff'), { forced: command.forced });
      return ctx;
    case 'SaveAndShutdown':
      await ports.game.saveAndShutdown({ graceSeconds: command.graceSeconds });
      return ctx;
    case 'Notify':
      await ports.comms.notify(command.notification);
      return ctx;
    case 'QueryPlayers':
      // No-op: player observation is driven by the shell's poll loop, which calls
      // getActivePlayers directly and feeds PlayersObserved back into reduce (see ADR 0004).
      return ctx;
    /* v8 ignore next 2 */
    default:
      return assertNever(command);
  }
}

function requireHandle(ctx: RuntimeContext, command: string): ComputeHandle {
  if (ctx.handle === undefined) {
    throw new Error(`executeCommands: '${command}' requires a provisioned handle, but none exists`);
  }
  return ctx.handle;
}

// Unreachable exhaustiveness guard (the command switch is total). Whole function ignored so it
// doesn't count as an uncovered function under the 100% gate.
/* v8 ignore start */
function assertNever(x: never): never {
  throw new Error(`executeCommands: unhandled command ${JSON.stringify(x)}`);
}
/* v8 ignore stop */
