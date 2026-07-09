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
  GameServerPort,
} from '@bonfire/core';
import type { Heartbeat, HeartbeatReader } from '@bonfire/heartbeat';
import { helpText } from './help.js';
import type { ParsedCommand } from './parse.js';
import type { InFlightOperation, OperationKind, OperationsGate } from './operations.js';

export interface CommandHandlerPorts {
  readonly compute: ComputePort;
  readonly archive: ArchivePort;
  readonly gameAt: (host: string) => GameServerPort; // build a game client for a live host (hibernate)
  readonly heartbeat: HeartbeatReader; // player status while the game REST stays firewalled (D5.1)
  readonly reply: (message: string) => Promise<void>; // the request/response answer to the operator
  readonly clock?: () => Date; // for heartbeat freshness; injectable for tests, defaults to wall clock
  // In-flight saga visibility (ADR 0016 D1): a wake/hibernate drives the VM through raw states that
  // mislead when read in isolation, so light/status/who consult this BEFORE trusting a compute
  // snapshot, and the handler brackets its own long orchestrations. Absent = raw-snapshot behavior.
  readonly operations?: OperationsGate;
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
  // A heartbeat older than this counts as "the in-VM watcher went quiet" (it publishes every poll,
  // ~30s). status/who report that plainly instead of guessing — the operator must never have to
  // decode what a message "really means" (found live, repeatedly).
  readonly heartbeatStaleMs?: number;
}

// What the inside of the server is verifiably doing, from the heartbeat + its freshness. This is the
// honest vocabulary status/who speak: VM state and game state are DIFFERENT layers, reported apart.
type GameSignal =
  | { kind: 'none' } // never published (first boot installs the game; or the agent never started)
  | { kind: 'stale'; ageMs: number } // published before, quiet past the threshold
  | { kind: 'fresh'; beat: Heartbeat };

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
    const op = this.inFlight();
    if (op !== null) {
      if (op.kind === 'wake') {
        await this.ports.reply(this.kindlingMessage(op));
        return true; // a boot IS in progress; the host's watcher gate dedupes
      }
      // Relighting mid-archive is the disk-detach race from the other side — decline plainly.
      await this.ports.reply('🌌 The bonfire is being archived right now — try again once it finishes.');
      return false;
    }
    const state = await this.ports.compute.getState(this.currentHandle);
    switch (state.tag) {
      case 'Running':
        await this.ports.reply(
          state.address === undefined
            ? '🔥 Already lit — the VM is in transition, its address will follow shortly.'
            : `🔥 Already lit at \`${state.address}\`.`,
        );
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
        await this.guarded('wake', () =>
          wake(this.hibernationPorts('unused'), { spec: this.config.spec }, { archiveId: this.config.archiveId }),
        );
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

  // The VM being up and the game being joinable are DIFFERENT facts; conflating them made every
  // message a guessing game for the operator (found live). status reports both layers explicitly.
  // During a saga the compute snapshot is noise, not signal (a mid-wake VM reads TERMINATED and the
  // old reply — "Resting: light to relight" — invited powering it on mid-import), so the in-flight
  // gate answers first (ADR 0016 D1).
  private async status(): Promise<void> {
    const op = this.inFlight();
    if (op !== null) {
      return this.ports.reply(op.kind === 'wake' ? this.kindlingMessage(op) : this.archivingMessage(op));
    }
    const state = await this.ports.compute.getState(this.currentHandle);
    switch (state.tag) {
      case 'Running': {
        // A Running snapshot without an address is a TRANSITION (powering on before the NAT IP
        // lands, or STOPPING folded into Running — ADR 0008 D4), never "up at `unknown address`".
        if (state.address === undefined) {
          return this.ports.reply('🌋 The VM is in transition (powering on or off) — no address right now. Check again shortly.');
        }
        const address = state.address;
        const signal = await this.gameSignal();
        switch (signal.kind) {
          case 'none':
            return this.ports.reply(
              `🌋 The VM is up at \`${address}\`, but no signals from inside yet — a first boot installs the game (~15 min). Not joinable yet.`,
            );
          case 'stale':
            return this.ports.reply(
              `⚠️ The VM is up at \`${address}\`, but the in-VM watcher went quiet ~${minutes(signal.ageMs)} min ago — the game may be restarting. Check again shortly.`,
            );
          case 'fresh':
            return signal.beat.online
              ? this.ports.reply(
                  `🔥 Lit and joinable at \`${address}\` — ${signal.beat.players.length} online.${this.joinHint()}`,
                )
              : this.ports.reply(
                  `🌋 The VM is up at \`${address}\`, but the game inside is still booting — not joinable yet.`,
                );
          /* v8 ignore next 2 */
          default:
            return assertNever(signal);
        }
      }
      case 'Starting':
        return this.ports.reply('🌋 The VM is starting — the game is not up yet.');
      case 'Stopped':
        return this.ports.reply('💤 Resting (VM off; the world is on its disk). `/bonfire light` to relight.');
      case 'Absent':
        return this.ports.reply('🌑 Dark (no VM; the world lives in cold storage if it was archived). `/bonfire light` restores it.');
      case 'Failed':
        return this.ports.reply(`⚠️ Failed: ${state.reason}`);
      /* v8 ignore next 2 */
      default:
        return assertNever(state);
    }
  }

  private async who(): Promise<void> {
    const op = this.inFlight();
    if (op !== null) {
      return this.ports.reply(
        op.kind === 'wake'
          ? '🔥 Kindling — the world is still being restored; nobody is around yet.'
          : '🌌 Archiving — the world is being put into cold storage; nobody is around.',
      );
    }
    const state = await this.ports.compute.getState(this.currentHandle);
    if (state.tag === 'Stopped') return this.ports.reply('💤 The bonfire is resting — nobody is around.');
    if (state.tag === 'Absent') return this.ports.reply('🌑 The bonfire is dark — nobody is around.');
    if (state.tag !== 'Running') {
      return this.ports.reply('🌋 The server is not up yet — nobody is around.');
    }
    const signal = await this.gameSignal();
    switch (signal.kind) {
      case 'none':
        return this.ports.reply('🌋 No signals from inside yet — the game is likely still installing (first boot).');
      case 'stale':
        return this.ports.reply(
          `⚠️ The in-VM watcher went quiet ~${minutes(signal.ageMs)} min ago — the game may be restarting.`,
        );
      case 'fresh': {
        if (!signal.beat.online) {
          return this.ports.reply('🌋 The game is still booting — not joinable yet.');
        }
        if (signal.beat.players.length === 0) {
          return this.ports.reply('Nobody is online right now — the game is up and joinable.');
        }
        return this.ports.reply(`🎮 Online: ${signal.beat.players.map((p) => p.name).join(', ')}`);
      }
      /* v8 ignore next 2 */
      default:
        return assertNever(signal);
    }
  }

  // Reduce the heartbeat + its server-side update time to what is verifiably known about the game.
  private async gameSignal(): Promise<GameSignal> {
    const record = await this.ports.heartbeat.read(this.config.archiveId);
    if (record === null) return { kind: 'none' };
    const now = this.ports.clock?.() ?? /* v8 ignore next */ new Date();
    const ageMs = now.getTime() - record.publishedAt.getTime();
    if (ageMs > (this.config.heartbeatStaleMs ?? DEFAULT_HEARTBEAT_STALE_MS)) return { kind: 'stale', ageMs };
    return { kind: 'fresh', beat: record.heartbeat };
  }

  // The Xbox/Game-Pass client cannot direct-connect to an internet IP — it joins via the in-game
  // community browser (ADR 0014-era live finding), so the joinable message says where to look.
  private joinHint(): string {
    const serverName = this.config.spec.env['SERVER_NAME'];
    return serverName === undefined ? '' : ` Xbox/Game Pass: community browser → "${serverName}".`;
  }

  // --- admin tier ---

  private async kindle(): Promise<void> {
    const handle = await this.ports.compute.provision(this.config.spec);
    await this.ports.compute.powerOn(handle);
    return this.announceLit(handle);
  }

  private async wakeUp(): Promise<void> {
    const ctx = await this.guarded('wake', () =>
      wake(this.hibernationPorts('unused'), { spec: this.config.spec }, { archiveId: this.config.archiveId }),
    );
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
    const host = hostOf(state.address);
    await this.guarded('hibernate', () =>
      hibernate(
        this.hibernationPorts(host),
        { spec: this.config.spec, handle: this.currentHandle },
        { archiveId: this.config.archiveId, graceSeconds: this.config.graceSeconds },
      ),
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
    await this.guarded('hibernate', () =>
      coldStore(
        { compute: this.ports.compute, archive: this.ports.archive },
        { spec: this.config.spec, handle: this.currentHandle },
        { archiveId: this.config.archiveId },
      ),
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

  // --- in-flight saga plumbing (ADR 0016 D1) ---

  private inFlight(): InFlightOperation | null {
    return this.ports.operations?.current() ?? null;
  }

  private now(): Date {
    return this.ports.clock?.() ?? /* v8 ignore next */ new Date();
  }

  // Bracket a long orchestration so light/status/who can answer the truth while it runs. `finally`
  // so a failed saga never leaves a stale latch (the failure reply itself comes from handle()).
  private async guarded<T>(kind: OperationKind, run: () => Promise<T>): Promise<T> {
    this.ports.operations?.begin(kind, this.now());
    try {
      return await run();
    } finally {
      this.ports.operations?.end();
    }
  }

  private kindlingMessage(op: InFlightOperation): string {
    return `🔥 Kindling — the world is being restored from the archive (~${minutes(this.now().getTime() - op.startedAt.getTime())} min in). The address arrives with the ready announcement.`;
  }

  private archivingMessage(op: InFlightOperation): string {
    return `🌌 Archiving — the world is being exported to cold storage (~${minutes(this.now().getTime() - op.startedAt.getTime())} min in).`;
  }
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

const DEFAULT_HEARTBEAT_STALE_MS = 180_000; // 6 missed ~30s publishes = the watcher is genuinely quiet

function minutes(ms: number): number {
  return Math.round(ms / 60_000);
}

// Unreachable exhaustiveness guard; whole function ignored so it is not an uncovered function.
/* v8 ignore start */
function assertNever(x: never): never {
  throw new Error(`comms-discord: unhandled variant ${JSON.stringify(x)}`);
}
/* v8 ignore stop */
