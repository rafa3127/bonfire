import { describe, expect, it } from 'vitest';
import type { StateBlob } from '@bonfire/core';
import { FakeComms } from './fake-comms.js';
import { FakeCompute } from './fake-compute.js';
import { FakeGameServer } from './fake-game-server.js';

async function* blobOf(bytes: Uint8Array): StateBlob {
  yield bytes;
}

async function collect(blob: StateBlob): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of blob) chunks.push(chunk);
  return chunks.length === 1 ? (chunks[0] as Uint8Array) : new Uint8Array();
}

describe('FakeCompute', () => {
  it('walks Stopped -> Running -> Stopped and records calls', async () => {
    const compute = new FakeCompute();
    const handle = await compute.provision({ name: 'p', image: 'i', env: {}, ports: [], volumes: [] });
    expect(await compute.getState(handle)).toEqual({ tag: 'Stopped' });

    await compute.powerOn(handle);
    expect(await compute.getState(handle)).toEqual({ tag: 'Running', health: 'healthy' });

    await compute.powerOff(handle, { forced: true });
    expect(await compute.getState(handle)).toEqual({ tag: 'Stopped' });

    expect(compute.calls.provision).toHaveLength(1);
    expect(compute.calls.powerOn).toEqual([handle.id]);
    expect(compute.calls.powerOff).toEqual([{ id: handle.id, forced: true }]);
  });

  it('reports configurable health', async () => {
    const compute = new FakeCompute({ health: 'starting' });
    const handle = await compute.provision({ name: 'p', image: 'i', env: {}, ports: [], volumes: [] });
    await compute.powerOn(handle);
    expect(await compute.getState(handle)).toEqual({ tag: 'Running', health: 'starting' });
  });

  it('surfaces an address on Running derived from the first published port', async () => {
    const compute = new FakeCompute();
    const handle = await compute.provision({
      name: 'p',
      image: 'i',
      env: {},
      ports: [{ port: 8211, protocol: 'udp' }],
      volumes: [],
    });
    await compute.powerOn(handle);
    expect(await compute.getState(handle)).toEqual({ tag: 'Running', health: 'healthy', address: 'localhost:8211' });
  });

  it('adopts the existing resource when re-provisioned with the same name (ADR 0020)', async () => {
    const compute = new FakeCompute();
    const a = await compute.provision({ name: 'p', image: 'i', env: {}, ports: [], volumes: [] });
    await compute.powerOn(a);
    const b = await compute.provision({ name: 'p', image: 'i', env: {}, ports: [], volumes: [] });
    expect(b.id).toBe(a.id); // same resource
    expect(await compute.getState(b)).toEqual({ tag: 'Running', health: 'healthy' }); // undisturbed
  });

  it('gives distinct resources (different names) distinct handles', async () => {
    const compute = new FakeCompute();
    const a = await compute.provision({ name: 'p', image: 'i', env: {}, ports: [], volumes: [] });
    const b = await compute.provision({ name: 'q', image: 'i', env: {}, ports: [], volumes: [] });
    expect(a.id).not.toBe(b.id);
  });

  it('creates a fresh resource when re-provisioned after destroy (name freed, ADR 0020)', async () => {
    const compute = new FakeCompute();
    const a = await compute.provision({ name: 'p', image: 'i', env: {}, ports: [], volumes: [] });
    await compute.destroy(a);
    const b = await compute.provision({ name: 'p', image: 'i', env: {}, ports: [], volumes: [] });
    expect(b.id).not.toBe(a.id);
  });

  it('returns Absent for an unknown handle and defaults powerOff to graceful', async () => {
    const compute = new FakeCompute();
    expect(await compute.getState({ id: 'ghost' })).toEqual({ tag: 'Absent' });
    const handle = await compute.provision({ name: 'p', image: 'i', env: {}, ports: [], volumes: [] });
    await compute.powerOff(handle);
    expect(compute.calls.powerOff).toEqual([{ id: handle.id, forced: false }]);
  });

  it('throws when powering an un-provisioned handle', async () => {
    const compute = new FakeCompute();
    await expect(compute.powerOn({ id: 'ghost' })).rejects.toThrow(/unknown handle/);
    await expect(compute.powerOff({ id: 'ghost' })).rejects.toThrow(/unknown handle/);
  });

  it('round-trips saved state through import/export, and destroy clears it', async () => {
    const compute = new FakeCompute();
    const handle = await compute.provision({ name: 'p', image: 'i', env: {}, ports: [], volumes: [] });
    const data = new Uint8Array([7, 8, 9]);
    await compute.importState(handle, blobOf(data));
    expect(await collect(await compute.exportState(handle))).toEqual(data);

    await compute.destroy(handle);
    expect(await compute.getState(handle)).toEqual({ tag: 'Absent' });
    expect(compute.calls.destroy).toEqual([handle.id]);
  });
});

describe('FakeGameServer', () => {
  it('reflects the configured player list in status and getActivePlayers', async () => {
    const game = new FakeGameServer();
    game.setPlayers([{ name: 'Ash' }]);
    expect(await game.status()).toEqual({ tag: 'Online', players: 1 });
    expect(await game.getActivePlayers()).toEqual([{ name: 'Ash' }]);
  });

  it('reports Unreachable when set unreachable', async () => {
    const game = new FakeGameServer();
    game.setReachable(false);
    expect(await game.status()).toEqual({ tag: 'Unreachable' });
  });

  it('saveAndShutdown records the call, empties players and goes unreachable', async () => {
    const game = new FakeGameServer();
    game.setPlayers([{ name: 'Ash' }, { name: 'Solaire' }]);
    await game.saveAndShutdown({ graceSeconds: 30, message: 'bye' });
    expect(game.calls.saveAndShutdown).toEqual([{ graceSeconds: 30, message: 'bye' }]);
    expect(await game.getActivePlayers()).toEqual([]);
    expect(await game.status()).toEqual({ tag: 'Unreachable' });
  });
});

describe('FakeComms', () => {
  it('records notifications in order', async () => {
    const comms = new FakeComms();
    await comms.notify({ tag: 'PlayersUpdate', count: 1 });
    await comms.notify({ tag: 'GoingDark', reason: 'operator' });
    expect(comms.notifications).toEqual([
      { tag: 'PlayersUpdate', count: 1 },
      { tag: 'GoingDark', reason: 'operator' },
    ]);
  });

  it('replays queued inbound commands in order then stops', async () => {
    const comms = new FakeComms();
    comms.queue({ tag: 'Kindle' }, { tag: 'Status' });
    const received = [];
    for await (const command of comms.receiveCommands()) {
      received.push(command);
    }
    expect(received).toEqual([{ tag: 'Kindle' }, { tag: 'Status' }]);
  });
});
