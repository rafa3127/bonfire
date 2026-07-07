#!/usr/bin/env node
// One-shot registration of the two-tier slash commands against a guild (same as the local proof —
// guild-scoped propagates instantly and this platform serves one guild). Deliberately NOT part of the
// service's env schema: only this script needs the bot token, so the Cloud Run service never carries
// it (least secrets). Idempotent: PUT replaces the guild's full command set.

import { z } from 'zod';
import { ALL_COMMANDS, toRegistrationPayload } from '@bonfire/comms-discord';

const e = z
  .object({
    DISCORD_BOT_TOKEN: z.string().min(1, 'DISCORD_BOT_TOKEN is required'),
    DISCORD_APP_ID: z.string().min(1, 'DISCORD_APP_ID is required'),
    DISCORD_GUILD_ID: z.string().min(1, 'DISCORD_GUILD_ID is required'),
  })
  .parse(process.env);

const url = `https://discord.com/api/v10/applications/${e.DISCORD_APP_ID}/guilds/${e.DISCORD_GUILD_ID}/commands`;

const res = await fetch(url, {
  method: 'PUT',
  headers: {
    Authorization: `Bot ${e.DISCORD_BOT_TOKEN}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(toRegistrationPayload(ALL_COMMANDS)),
});

if (!res.ok) {
  throw new Error(`command registration failed: ${res.status} ${await res.text()}`);
}

const names = ALL_COMMANDS.map((c) => `/${c.name}`).join(', ');
process.stdout.write(`Registered ${names} in guild ${e.DISCORD_GUILD_ID}.\n`);
