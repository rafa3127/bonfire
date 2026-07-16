import { describe, expect, it } from 'vitest';
import { gameContract } from '@bonfire/test-support';
import { AstroneerServer } from './astroneer-server.js';
import type { AstroneerConsole } from './console-client.js';

// Source of truth: ADR 0017 — status/players over query(), save+grace+shutdown over send(); the
// grace wait is the ADAPTER's (DSServerShutdown is immediate) and `message` has nowhere to go.

const STATS = { build: '1.29.104.0', playersInGame: 2, serverName: 'Bonfire Astro' };
const PLAYERS = {
  playerInfo: [
    { playerName: 'Rafa', playerGuid: 'g1', inGame: true },
    { playerName: 'Gone', playerGuid: 'g2', inGame: false },
  ],
};

// Recording console double: canned replies per command; every call and sleep is captured.
function fakeConsole(replies: Record<string, unknown> = { DSServerStatistics: STATS, DSListPlayers: PLAYERS }) {
  const calls: string[] = [];
  const sleeps: number[] = [];
  const console: AstroneerConsole = {
    query(command) {
      calls.push(command);
      const reply = replies[command];
      if (reply === undefined) return Promise.reject(new Error(`no canned reply for ${command}`));
      return Promise.resolve(reply);
    },
    send(command) {
      calls.push(command);
      return Promise.resolve();
    },
  };
  const server = new AstroneerServer({
    host: '127.0.0.1',
    consolePort: 1234,
    console,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });
  return { server, calls, sleeps };
}

describe('AstroneerServer', () => {
  it('status maps DSServerStatistics to Online with players and version', async () => {
    const { server } = fakeConsole();
    await expect(server.status()).resolves.toEqual({ tag: 'Online', players: 2, version: '1.29.104.0' });
  });

  it('status omits version when the build field is absent', async () => {
    const { server } = fakeConsole({ DSServerStatistics: { playersInGame: 0 } });
    await expect(server.status()).resolves.toEqual({ tag: 'Online', players: 0 });
  });

  it('status answers Unreachable when the console fails (never throws)', async () => {
    const { server } = fakeConsole({});
    await expect(server.status()).resolves.toEqual({ tag: 'Unreachable' });
  });

  it('status answers Unreachable when the console replies garbage', async () => {
    const { server } = fakeConsole({ DSServerStatistics: { playersInGame: 'many' } });
    await expect(server.status()).resolves.toEqual({ tag: 'Unreachable' });
  });

  it('getActivePlayers returns only connected players', async () => {
    const { server } = fakeConsole();
    await expect(server.getActivePlayers()).resolves.toEqual([{ name: 'Rafa', playerId: 'g1' }]);
  });

  it('getActivePlayers propagates a console failure (the watch loop absorbs it, per ADR 0005)', async () => {
    const { server } = fakeConsole({});
    await expect(server.getActivePlayers()).rejects.toThrow(/no canned reply/);
  });

  it('saveAndShutdown saves, waits the grace, then shuts down — in that order', async () => {
    const { server, calls, sleeps } = fakeConsole();
    await server.saveAndShutdown({ graceSeconds: 30, message: 'ignored — no broadcast exists' });
    expect(calls).toEqual(['DSSaveGame', 'DSServerShutdown']);
    expect(sleeps).toEqual([30_000]);
  });

  it('saveAndShutdown skips the wait entirely for a zero grace', async () => {
    const { server, calls, sleeps } = fakeConsole();
    await server.saveAndShutdown({ graceSeconds: 0 });
    expect(calls).toEqual(['DSSaveGame', 'DSServerShutdown']);
    expect(sleeps).toEqual([]);
  });
});

// The shared port contract, against the fake transport — the same bar every game adapter meets.
gameContract('AstroneerServer (fake console)', () => fakeConsole().server);
