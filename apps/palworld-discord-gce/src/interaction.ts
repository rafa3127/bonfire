// Interaction routing: a (signature-verified) webhook body -> what the host must do. Zod at the
// boundary, like every composition root: Discord's payload is external input. Pure and total — the
// HTTP server turns the decision into a response; the CommandHandler does the actual work.

import { z } from 'zod';
import { parseInteraction, type ParsedCommand } from '@bonfire/comms-discord';

// Discord interaction types (the two a slash-command endpoint must handle).
const PING = 1;
const APPLICATION_COMMAND = 2;

// Discord permission bit for "Manage Server" — must match commands.ts's ADMIN_PERMISSION gate.
const MANAGE_GUILD = 32n;

const InteractionSchema = z.object({
  type: z.number().int(),
  token: z.string().optional(), // needed to PATCH the deferred reply's @original
  channel_id: z.string().optional(),
  data: z
    .object({
      name: z.string(),
      options: z.array(z.object({ name: z.string() })).optional(),
    })
    .optional(),
  member: z
    .object({
      permissions: z.string().regex(/^\d+$/).optional(), // a permission bitfield, as a decimal string
    })
    .optional(),
});

export type InteractionDecision =
  | { kind: 'pong' } // Discord's endpoint-validation PING
  | { kind: 'bad-request' } // not an interaction this host serves
  | { kind: 'reject'; content: string } // answered immediately, ephemeral (unknown command / wrong channel)
  | { kind: 'command'; parsed: ParsedCommand; authorized: boolean; token: string; game: string };

export interface ChannelRouting {
  // Channel -> game routing (ADR 0019 D1): resolve a channel to the game key (the wiring's
  // instanceName) it controls, or undefined when the channel controls no bonfire. The composition
  // root owns the map; this router only carries the verdict into the decision.
  gameForChannel: (channelId: string | undefined) => string | undefined;
}

export function routeInteraction(body: unknown, opts: ChannelRouting): InteractionDecision {
  const result = InteractionSchema.safeParse(body);
  if (!result.success) return { kind: 'bad-request' };
  const interaction = result.data;

  if (interaction.type === PING) return { kind: 'pong' };
  if (interaction.type !== APPLICATION_COMMAND || interaction.data === undefined || interaction.token === undefined) {
    return { kind: 'bad-request' };
  }

  // Channel -> game routing: an unmapped channel is refused, same policy (and same words) as the
  // single-entry version this generalizes.
  const game = opts.gameForChannel(interaction.channel_id);
  if (game === undefined) {
    return { kind: 'reject', content: '🌫️ This channel does not control any bonfire.' };
  }

  const parsed = parseInteraction({
    commandName: interaction.data.name,
    subcommand: interaction.data.options?.[0]?.name ?? '',
  });
  if (parsed === null) return { kind: 'reject', content: '❓ Unknown command.' };

  // Server-side mirror of the registration-side gate (ADMIN_PERMISSION = Manage Server), in case a
  // guild admin loosens the command's Discord-side permission.
  const permissions = interaction.member?.permissions;
  const authorized = permissions !== undefined && (BigInt(permissions) & MANAGE_GUILD) !== 0n;

  return { kind: 'command', parsed, authorized, token: interaction.token, game };
}
