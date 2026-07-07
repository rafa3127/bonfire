#!/usr/bin/env node
// palworld-discord-local — composition root for the Discord front door over the LOCAL slice
// (ADR 0012, local proof): a discord.js gateway client (no inbound webhook, no tunnel) wired to
// DockerCompute + LocalArchive + the local Palworld REST. The imperative shell: it maps a gateway
// interaction to the adapter's DiscordInteraction, acks within Discord's 3s window (D6:
// deferReply now, editReply with the outcome), and delegates everything else to the
// CommandHandler. No domain logic lives here.

import { Client, Events, GatewayIntentBits, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { pino } from 'pino';
import { CommandHandler, DiscordNotifier, announceWhenReady, parseInteraction } from '@bonfire/comms-discord';
import { DockerCompute } from '@bonfire/compute-docker';
import { LocalArchive } from '@bonfire/archive-local';
import { loadConfig } from './config.js';
import { gameAt } from './game-wiring.js';
import { LocalProbeHeartbeat } from './heartbeat-local.js';

const config = loadConfig(process.env);
const log = pino({ level: process.env.LOG_LEVEL ?? 'info' });

const compute = new DockerCompute();
const archive = new LocalArchive(config.archiveDir);
const gameFor = (host: string) => gameAt(host, config.game);
const localGame = gameFor(config.game.host);
const heartbeat = new LocalProbeHeartbeat(localGame);
const notifier =
  config.discord.channelWebhookUrl === undefined
    ? undefined
    : new DiscordNotifier({ webhookUrl: config.discord.channelWebhookUrl });

// Intents that (may) start a boot — the ones whose eventual readiness is worth announcing to the
// channel (ADR 0012 D6: the outcome goes out-of-band via the webhook, not the interaction reply).
const BOOT_INTENTS = new Set(['Light', 'Kindle', 'Wake']);

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, (ready) => {
  log.info({ user: ready.user.tag, announcements: notifier !== undefined }, 'bonfire discord bot ready');
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  const source = {
    commandName: interaction.commandName,
    subcommand: interaction.options.getSubcommand(false) ?? '',
    user: interaction.user.tag,
    channelId: interaction.channelId,
  };
  // Channel -> server routing, single-entry version: this composition root drives ONE game, so an
  // unmapped channel is refused. With a second game this becomes a channelId -> wiring lookup
  // (one channel per game), with the adapter untouched — the CommandHandler is already per-spec.
  if (config.discord.channelId !== undefined && interaction.channelId !== config.discord.channelId) {
    log.info(source, 'interaction refused: unmapped channel');
    await interaction.reply({ content: '🌫️ This channel does not control any bonfire.', flags: MessageFlags.Ephemeral });
    return;
  }
  const parsed = parseInteraction(source);
  if (parsed === null) {
    log.warn(source, 'interaction refused: unknown command');
    await interaction.reply({ content: '❓ Unknown command.', flags: MessageFlags.Ephemeral });
    return;
  }
  // Ack immediately (D6); kindle/wake/hibernate take well past Discord's 3s interaction window.
  await interaction.deferReply();
  const handler = new CommandHandler(
    {
      compute,
      archive,
      gameAt: gameFor,
      heartbeat,
      reply: async (message) => {
        log.info({ ...source, reply: message }, 'replying');
        await interaction.editReply(message);
      },
    },
    { spec: config.spec, archiveId: config.spec.name, graceSeconds: config.graceSeconds },
  );
  // Mirrors the registration-side gate (ADMIN_PERMISSION = Manage Server); the handler enforces it
  // server-side in case a guild admin loosens the command's Discord-side permission.
  const authorized = interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
  log.info({ ...source, intent: parsed.intent.tag, tier: parsed.tier, authorized }, 'handling interaction');
  let started: boolean;
  try {
    started = await handler.handle(parsed, { authorized });
  } catch (err) {
    // The handler already replies on use-case failures; this catches reply/transport failures so a
    // dropped interaction never kills the gateway client (same shell-resilience stance as ADR 0005).
    log.error({ ...source, err }, 'interaction failed past the handler');
    return;
  }
  // Fire-and-forget: if this interaction actually kicked off a boot (`started` — a failed or
  // declined light must not spawn a watcher that later posts a misleading timeout), tell the channel
  // when the game is joinable (the container is Running long before the game answers). Locally the
  // REST is reachable, so the probe asks the game directly; the cloud host probes the heartbeat.
  // Best-effort — a failed announcement never affects the interaction that triggered it.
  if (started && notifier !== undefined && BOOT_INTENTS.has(parsed.intent.tag)) {
    const joinAddress = `${config.game.host}:${config.game.gamePort}`;
    log.info({ intent: parsed.intent.tag, joinAddress }, 'watching game readiness');
    void announceWhenReady(
      async () => (await localGame.status()).tag === 'Online',
      (content) => {
        log.info({ content }, 'posting readiness announcement');
        return notifier.post(content);
      },
      joinAddress,
      config.readiness,
    ).catch((err) => log.error({ err }, 'readiness announce failed'));
  }
});

await client.login(config.discord.botToken);
