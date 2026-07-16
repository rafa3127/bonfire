// AnnounceOnLit — ADR 0018 D1: the "ready to join" announcement moves from the front door's
// readiness watcher into the in-VM agent. The agent IS the WatchEngine, so its first
// KINDLING -> LIT transition (the first successful player observation against localhost) is
// first-hand knowledge that the game accepts players — no heartbeat round-trip, no polling from
// outside the wall. This decorator wraps the agent's comms and turns exactly that notification
// into a channel post; every other call passes through to the inner port untouched.
//
// The join address is resolved lazily (async) because the VM learns its own external IP from the
// metadata server, and only needs it at the moment of the announcement. Dedupe is structural (one
// agent per VM, one engine, one first-LIT per boot) but guarded anyway: ONE announcement attempt
// per process, marked before the attempt, so a failure is swallowed and never retried on a later
// Lit — a stale "ready" long after the real moment would mislead more than a missing one. Failures
// must never break `notify`, mirroring HeartbeatPublishingPoll and the shell's port-failure
// resilience (ADR 0005): the channel's convenience never outranks the watch loop.

import type { CommunicationPort, DomainNotification, InboundCommand } from '@bonfire/core';
import { readyMessage } from './announce-ready.js';

export interface ReadyAnnouncement {
  post: (content: string) => Promise<void>; // e.g. DiscordNotifier.post (the channel webhook)
  joinAddress: () => Promise<string>; // async: resolved (metadata server) when the moment comes
}

export class AnnounceOnLit implements CommunicationPort {
  private announced = false;

  constructor(
    private readonly inner: CommunicationPort,
    private readonly announcement: ReadyAnnouncement,
  ) {}

  receiveCommands(): AsyncIterable<InboundCommand> {
    return this.inner.receiveCommands();
  }

  async notify(notification: DomainNotification): Promise<void> {
    await this.inner.notify(notification);
    if (this.announced || notification.tag !== 'StateChanged') return;
    if (notification.from !== 'Kindling' || notification.to !== 'Lit') return;
    this.announced = true; // before the attempt: one attempt per boot, success or not
    try {
      await this.announcement.post(readyMessage(await this.announcement.joinAddress()));
    } catch {
      // Best-effort announcement: swallow so a webhook/metadata hiccup never breaks the notify.
    }
  }
}
