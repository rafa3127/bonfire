// @bonfire/comms-discord — the Discord communicator (ADR 0012). Built and tested locally with fakes:
//  - DiscordNotifier: the outbound half (notify over a channel webhook), reusable by the external
//    front door AND the in-VM agent.
//  - parseInteraction + CommandHandler: the request/response inbound (slash command -> intent ->
//    one-shot use-case), with no live engine. `core` is untouched.
//  - the two-tier slash command definitions. It CONSUMES the player-status heartbeat port, which now
//    lives in @bonfire/heartbeat (shared with the watchdog and the in-VM agent), not here.
// Deferred to the cloud run: the live Cloud Function host and the Discord application/command
// registration. (The real heartbeat over GCS now lands in Milestone 5, ADR 0013 D5.)

export const COMMS_DISCORD_PACKAGE = '@bonfire/comms-discord' as const;

export { formatNotification } from './format.js';
export { DiscordNotifier } from './discord-notifier.js';
export type { DiscordNotifierOptions, HttpClient, HttpInit, HttpResponse } from './discord-notifier.js';

export { parseInteraction } from './parse.js';
export { helpText } from './help.js';
export type { CommandIntent, CommandTier, ParsedCommand, DiscordInteraction } from './parse.js';

export { CommandHandler } from './command-handler.js';
export type { CommandHandlerPorts, CommandHandlerConfig } from './command-handler.js';

export { ALL_COMMANDS, GAMER_COMMAND, ADMIN_COMMAND, ADMIN_PERMISSION } from './commands.js';
export type { SlashCommand, SlashSubcommand } from './commands.js';
