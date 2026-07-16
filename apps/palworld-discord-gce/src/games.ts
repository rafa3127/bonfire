// The game registry (ADR 0019 D1), factored out of main.ts so the multi-game invariants are
// unit-testable without booting the HTTP host: one entry per configured game, each with its OWN
// operations gate — sagas are per-server facts, so a Palworld wake must gate Palworld's light and
// nothing else — plus the channel -> game resolution the router consumes.

import { InMemoryOperationsGate } from '@bonfire/comms-discord';
import type { AppConfig, GameWiring } from './config.js';

export interface GameEntry {
  readonly wiring: GameWiring;
  readonly gate: InMemoryOperationsGate;
}

type GameConfig = Pick<AppConfig, 'games' | 'anyChannelGame'>;

// Game key (instanceName) -> wiring + gate. Built once per process: the gate must live as long as
// the process (ADR 0016 D1) and never be shared across games (ADR 0019 D1).
export function buildRegistry(config: GameConfig): ReadonlyMap<string, GameEntry> {
  const registry = new Map<string, GameEntry>();
  const wirings = [...config.games.values(), ...(config.anyChannelGame !== undefined ? [config.anyChannelGame] : [])];
  for (const wiring of wirings) {
    registry.set(wiring.instanceName, { wiring, gate: new InMemoryOperationsGate() });
  }
  return registry;
}

// Channel -> game key: the map lookup, falling back to the any-channel game (the first game when
// DISCORD_CHANNEL_ID is unset — the pre-0019 single-entry behavior, preserved). Unknown -> undefined
// -> the router refuses the channel, exactly as before.
export function channelResolver(config: GameConfig): (channelId: string | undefined) => string | undefined {
  return (channelId) => {
    const wiring = (channelId !== undefined ? config.games.get(channelId) : undefined) ?? config.anyChannelGame;
    return wiring?.instanceName;
  };
}
