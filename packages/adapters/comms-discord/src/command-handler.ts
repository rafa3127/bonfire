// CommandHandler — the request/response inbound for the Discord front door (ADR 0012 D-form). It maps
// a parsed operator intent to a one-shot core use-case / port call and answers via `reply` — the same
// orchestrations the palworld-gce CLI runs, but with NO live WatchEngine (a serverless host has none).
// Ports are injected so it is unit-testable with fakes; it depends only on core use-cases + port
// types, so `core` stays untouched (ADR 0012).

import { coldStore, hibernate, wake } from '@bonfire/core';
import type {
  ArchivePort,
  ComputeHandle,
  ComputePort,
  ComputeSpec,
  ComputeState,
  GameServerPort,
} from '@bonfire/core';
import type { HeartbeatReader } from '@bonfire/heartbeat';
import { helpText } from './help.js';
import type { ParsedCommand } from './parse.js';

export interface CommandHandlerPorts {
  readonly compute: ComputePort;
  readonly archive: ArchivePort;
  readonly gameAt: (host: string) => GameServerPort; // build a game client for a live host (hibernate)
  readonly heartbeat: HeartbeatReader; // player status while the game REST stays firewalled (D5.1)
  readonly reply: (message: string) => Promise<void>; // the request/response answer to the operator
}

export interface CommandHandlerConfig {
  readonly spec: ComputeSpec;
  readonly archiveId: string;
  readonly graceSeconds: number;
  // How `/bonfire-admin hibernate` archives (ADR 0014 D4). 'graceful' (default) asks the game to
  // save-and-shutdown first — only possible where its REST is reachable (the local slice). 'cold'
  // composes core `coldStore` and trusts the autosave — the only honest option for a cloud host: the
  // REST is firewalled to loopback (ADR 0011) and the in-VM agent takes no commands (ADR 0012 D1).
  readonly hibernateMode?: 'graceful' | 'cold';
}

export class CommandHandler {
  constructor(
    private readonly ports: CommandHandlerPorts,
    private readonly config: CommandHandlerConfig,
  ) {}

  // The canonical handle: real adapters name the resource after the spec (Docker container / GCE VM),
  // so a discrete command reconstructs it deterministically (mirrors palworld-gce / palworld-local).
  private get currentHandle(): ComputeHandle {
    return { id: this.config.spec.name };
  }

  // Resolves true when the command ran to completion AND — for boot intents — plausibly left a boot
  // in progress. The host uses it to decide whether to start a readiness watcher: a failed or
  // declined light must not spawn one that later posts a misleading timeout (found live in the
  // batched run, where watchers stacked up from failed lights).
  async handle(parsed: ParsedCommand, ctx: { authorized: boolean }): Promise<boolean> {
    if (parsed.tier === 'admin' && !ctx.authorized) {
      await this.ports.reply('⛔ That is an admin command.');
      return false;
    }
    try {
      return await this.dispatch(parsed);
    } catch (err) {
      await this.ports.reply(`⚠️ \`${parsed.intent.tag}\` failed: ${messageOf(err)}`);
      return false;
    }
  }

  private async dispatch({ intent, tier }: ParsedCommand): Promise<boolean> {
    switch (intent.tag) {
      case 'Light':
        return this.light();
      case 'Status':
        await this.status();
        return true;
      case 'Who':
        await this.who();
        return true;
      case 'Help':
        await this.ports.reply(helpText(tier, { coldHibernate: this.hibernateMode === 'cold' }));
        return true;
      case 'Kindle':
        await this.kindle();
        return true;
      case 'Wake':
        await this.wakeUp();
        return true;
      case 'Rest':
        await this.rest();
        return true;
      case 'Hibernate':
        await this.hibernateNow();
        return true;
      case 'Destroy':
        await this.destroy();
        return true;
      /* v8 ignore next 2 */
      default:
        return assertNever(intent);
    }
  }

  // --- gamer tier ---

  // Resolves true when a boot is plausibly in progress afterwards (the host's cue to watch for
  // readiness); false when light declined and started nothing.
  private async light(): Promise<boolean> {
    const state = await this.ports.compute.getState(this.currentHandle);
    switch (state.tag) {
      case 'Running':
        await this.ports.reply(`🔥 Already lit at \`${addressOf(state)}\`.`);
        return true; // the game may still be booting inside — a watcher resolves it either way
      case 'Starting':
        await this.ports.reply('🔥 The bonfire is already being lit…');
        return true;
      case 'Stopped':
        await this.ports.compute.powerOn(this.currentHandle);
        await this.announceLit();
        return true;
      case 'Absent': {
        // light never creates from nothing (ADR 0012 D4): from state alone, "never had a world" and
        // "the world was lost" are indistinguishable, and silently starting fresh could mask a data
        // catastrophe. Verify BEFORE any compute is touched (a failed wake must create nothing) and
        // answer plainly; fresh creation stays an explicit admin act.
        if (!(await this.ports.archive.exists(this.config.archiveId))) {
          await this.ports.reply(
            `🌑 There is no saved world for \`${this.config.archiveId}\` — nothing to relight. An admin can start a fresh one with \`/bonfire-admin kindle\`.`,
          );
          return false;
        }
        await wake(this.hibernationPorts('unused'), { spec: this.config.spec }, { archiveId: this.config.archiveId });
        await this.announceLit();
        return true;
      }
      case 'Failed':
        await this.ports.reply(`⚠️ The bonfire is in a failed state: ${state.reason}`);
        return false;
      /* v8 ignore next 2 */
      default:
        return assertNever(state);
    }
  }

  private async status(): Promise<void> {
    const state = await this.ports.compute.getState(this.currentHandle);
    switch (state.tag) {
      case 'Running': {
        const beat = (await this.ports.heartbeat.read(this.config.archiveId))?.heartbeat ?? null;
        const count = beat?.players.length ?? 0;
        return this.ports.reply(`🔥 Lit at \`${addressOf(state)}\` — ${count} online.`);
      }
      case 'Starting':
        return this.ports.reply('🔥 The bonfire is being lit…');
      case 'Stopped':
        return this.ports.reply('💤 Resting (powered off). `/bonfire light` to wake it.');
      case 'Absent':
        return this.ports.reply('🌑 Dark (hibernated). `/bonfire light` to bring it back.');
      case 'Failed':
        return this.ports.reply(`⚠️ Failed: ${state.reason}`);
      /* v8 ignore next 2 */
      default:
        return assertNever(state);
    }
  }

  private async who(): Promise<void> {
    const beat = (await this.ports.heartbeat.read(this.config.archiveId))?.heartbeat ?? null;
    if (beat === null || !beat.online) {
      return this.ports.reply('🌑 The bonfire is dark — nobody is around.');
    }
    if (beat.players.length === 0) {
      return this.ports.reply('Nobody is online right now.');
    }
    return this.ports.reply(`🎮 Online: ${beat.players.map((p) => p.name).join(', ')}`);
  }

  // --- admin tier ---

  private async kindle(): Promise<void> {
    const handle = await this.ports.compute.provision(this.config.spec);
    await this.ports.compute.powerOn(handle);
    return this.announceLit(handle);
  }

  private async wakeUp(): Promise<void> {
    const ctx = await wake(this.hibernationPorts('unused'), { spec: this.config.spec }, { archiveId: this.config.archiveId });
    return this.announceLit(ctx.handle);
  }

  private async rest(): Promise<void> {
    // Admin force-stop (ADR 0012 D5.2): a non-graceful power-off; Palworld's autosave covers the world.
    await this.ports.compute.powerOff(this.currentHandle, { forced: true });
    return this.ports.reply('💤 Forced the bonfire to rest (powered off; relied on autosave).');
  }

  private get hibernateMode(): 'graceful' | 'cold' {
    return this.config.hibernateMode ?? 'graceful';
  }

  private async hibernateNow(): Promise<void> {
    if (this.hibernateMode === 'cold') return this.coldHibernate();
    const state = await this.ports.compute.getState(this.currentHandle);
    if (state.tag !== 'Running' || state.address === undefined) {
      return this.ports.reply('⚠️ The bonfire must be lit (with an address) to hibernate it gracefully.');
    }
    await hibernate(
      this.hibernationPorts(hostOf(state.address)),
      { spec: this.config.spec, handle: this.currentHandle },
      { archiveId: this.config.archiveId, graceSeconds: this.config.graceSeconds },
    );
    return this.ports.reply(`🌌 Hibernated to \`${this.config.archiveId}\`; VM + disk destroyed.`);
  }

  // ADR 0014 D4: no external control plane can request a graceful save (REST is firewalled, the
  // agent takes no commands), so the cloud host archives cold — coldStore powers off idempotently,
  // exports, archives and destroys, trusting the game's autosave. The reply says so honestly.
  private async coldHibernate(): Promise<void> {
    const state = await this.ports.compute.getState(this.currentHandle);
    if (state.tag === 'Absent') {
      return this.ports.reply('🌑 Already dark — nothing to hibernate.');
    }
    await coldStore(
      { compute: this.ports.compute, archive: this.ports.archive },
      { spec: this.config.spec, handle: this.currentHandle },
      { archiveId: this.config.archiveId },
    );
    return this.ports.reply(
      `🌌 Hibernated to \`${this.config.archiveId}\` (cold: powered off trusting the autosave); VM + disk destroyed.`,
    );
  }

  private async destroy(): Promise<void> {
    await this.ports.compute.destroy(this.currentHandle);
    return this.ports.reply('💥 Destroyed the bonfire (VM + disk, no archive).');
  }

  // --- helpers ---

  // Honest wording: a Running compute is NOT a joinable game — the server inside boots for minutes
  // after power-on. The reply announces ignition; readiness is announced out-of-band when the game
  // answers (ADR 0012 D6: the outcome goes out over the channel webhook, not the interaction reply).
  private async announceLit(handle: ComputeHandle = this.currentHandle): Promise<void> {
    const state = await this.ports.compute.getState(handle);
    if (state.tag === 'Running' && state.address !== undefined) {
      return this.ports.reply(
        `🔥 Kindling — the server is coming up at \`${state.address}\`. It takes a few minutes to become joinable.`,
      );
    }
    return this.ports.reply('🔥 Kindling — the server is coming up. It takes a few minutes to become joinable.');
  }

  private hibernationPorts(host: string): { compute: ComputePort; game: GameServerPort; archive: ArchivePort } {
    return { compute: this.ports.compute, game: this.ports.gameAt(host), archive: this.ports.archive };
  }
}

function addressOf(state: Extract<ComputeState, { tag: 'Running' }>): string {
  return state.address ?? 'unknown address';
}

// Strip the port off an `ip:port` address to get the host the REST client connects to. `indexOf`
// (not split) so there is no unreachable `?? fallback` branch for the 100% gate.
function hostOf(address: string): string {
  const colon = address.indexOf(':');
  return colon === -1 ? address : address.slice(0, colon);
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// Unreachable exhaustiveness guard; whole function ignored so it is not an uncovered function.
/* v8 ignore start */
function assertNever(x: never): never {
  throw new Error(`comms-discord: unhandled variant ${JSON.stringify(x)}`);
}
/* v8 ignore stop */
