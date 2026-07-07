#!/usr/bin/env node
// One-shot registration of the two-tier slash commands (ADR 0012 D4) against a single guild.
// Guild-scoped registration propagates instantly (global takes up to an hour), which is what a
// local dev loop wants. Idempotent: PUT replaces the guild's full command set.

import { ALL_COMMANDS } from '@bonfire/comms-discord';
import { loadConfig } from './config.js';
import { toRegistrationPayload } from './registration.js';

const config = loadConfig(process.env);
const url = `https://discord.com/api/v10/applications/${config.discord.appId}/guilds/${config.discord.guildId}/commands`;

const res = await fetch(url, {
  method: 'PUT',
  headers: {
    Authorization: `Bot ${config.discord.botToken}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(toRegistrationPayload(ALL_COMMANDS)),
});

if (!res.ok) {
  throw new Error(`command registration failed: ${res.status} ${await res.text()}`);
}

const names = ALL_COMMANDS.map((c) => `/${c.name}`).join(', ');
process.stdout.write(`Registered ${names} in guild ${config.discord.guildId}.\n`);
