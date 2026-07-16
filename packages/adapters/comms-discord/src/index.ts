// @bonfire/comms-discord — the Discord communicator (ADR 0012). Built and tested locally with fakes:
//  - DiscordNotifier: the outbound half (notify over a channel webhook), reusable by the external
//    front door AND the in-VM agent.
//  - parseInteraction + CommandHandler: the request/response inbound (slash command -> intent ->
//    one-shot use-case), with no live engine. `core` is untouched.
//  - the two-tier slash command definitions. It CONSUMES the player-status heartbeat port, which now
//    lives in @bonfire/heartbeat (shared with the watchdog and the in-VM agent), not here.
//  - host-side building blocks shared by the gateway (local) and webhook (cloud) hosts: Ed25519
//    request verification, the D6 readiness watcher, the registration payload (ADR 0014).
//  - AnnounceOnLit: the in-VM ready announcement (ADR 0018 D1) — a CommunicationPort decorator the
//    cloud agents wrap around their comms to post "ready to join" on the first KINDLING -> LIT.

export const COMMS_DISCORD_PACKAGE = '@bonfire/comms-discord' as const;

export { formatNotification } from './format.js';
export { DiscordNotifier } from './discord-notifier.js';
export type { DiscordNotifierOptions, HttpClient, HttpInit, HttpResponse } from './discord-notifier.js';

export { parseInteraction } from './parse.js';
export { helpText } from './help.js';
export type { HelpOptions } from './help.js';
export type { CommandIntent, CommandTier, ParsedCommand, DiscordInteraction } from './parse.js';

export { CommandHandler } from './command-handler.js';
export type { CommandHandlerPorts, CommandHandlerConfig } from './command-handler.js';

export { InMemoryOperationsGate } from './operations.js';
export type { OperationsGate, OperationKind, InFlightOperation } from './operations.js';

export { ALL_COMMANDS, GAMER_COMMAND, ADMIN_COMMAND, ADMIN_PERMISSION } from './commands.js';
export type { SlashCommand, SlashSubcommand } from './commands.js';

export { publicKeyFromHex, verifyInteraction } from './verify.js';
export type { SignedRequest } from './verify.js';
export { announceWhenReady, readyMessage } from './announce-ready.js';
export type { ReadinessOptions, ReadinessProbe, Sleep } from './announce-ready.js';
export { AnnounceOnLit } from './announce-on-lit.js';
export type { ReadyAnnouncement } from './announce-on-lit.js';
export { toRegistrationPayload } from './registration.js';
export type { CommandRegistration } from './registration.js';
