import { describe, expect, it } from 'vitest';
import { coldStore, hibernate, wake, type HibernationPorts } from './hibernate.js';
import type { ComputeHandle, ComputePort, ComputeSpec } from '../ports/compute.js';
import type { GameServerPort } from '../ports/game.js';
import type { ArchivePort, StateBlob } from '../ports/archive.js';

// Source of truth: ADR 0006 + docs/03-domain-spec.md (Hibernation). hibernate/wake live outside the
// state machine, so they are tested directly as orchestration over recording doubles.

const spec: ComputeSpec = { name: 'palworld', image: 'img:latest', env: {}, ports: [], volumes: [] };
const handle: ComputeHandle = { id: 'container-1' };

async function* blobOf(text: string): StateBlob {
  yield new TextEncoder().encode(text);
}

// Recording doubles: every call is appended to `calls`; blob identity is captured so we can assert
// the exported blob is the one archived, and the loaded blob is the one restored.
function makePorts(exported: StateBlob, stored: StateBlob) {
  const calls: string[] = [];
  const rec: { saved?: StateBlob; imported?: StateBlob } = {};
  const compute: ComputePort = {
    async provision(s) {
      calls.push(`provision:${s.name}`);
      return handle;
    },
    async powerOn(h) {
      calls.push(`powerOn:${h.id}`);
    },
    async powerOff(h, opts) {
      calls.push(`powerOff:${h.id}:${opts?.forced ? 'forced' : 'graceful'}`);
    },
    async getState(h) {
      calls.push(`getState:${h.id}`);
      return { tag: 'Stopped' };
    },
    async destroy(h) {
      calls.push(`destroy:${h.id}`);
    },
    async exportState(h) {
      calls.push(`exportState:${h.id}`);
      return exported;
    },
    async importState(h, data) {
      calls.push(`importState:${h.id}`);
      rec.imported = data;
    },
  };
  const game: GameServerPort = {
    async status() {
      calls.push('status');
      return { tag: 'Online', players: 0 };
    },
    async getActivePlayers() {
      calls.push('getActivePlayers');
      return [];
    },
    async saveAndShutdown(o) {
      calls.push(`saveAndShutdown:${o.graceSeconds}`);
    },
  };
  const archive: ArchivePort = {
    async save(id, data) {
      calls.push(`archive.save:${id}`);
      rec.saved = data;
      return { id };
    },
    async load(id) {
      calls.push(`archive.load:${id}`);
      return stored;
    },
    async exists(id) {
      calls.push(`archive.exists:${id}`);
      return true;
    },
    async remove(id) {
      calls.push(`archive.remove:${id}`);
    },
  };
  return { ports: { compute, game, archive } satisfies HibernationPorts, calls, rec };
}

describe('hibernate', () => {
  it('saves, stops, exports, archives, then destroys — strictly in order', async () => {
    const exported = blobOf('world');
    const { ports, calls, rec } = makePorts(exported, blobOf('unused'));
    const ctx = await hibernate(ports, { spec, handle }, { archiveId: 'pal', graceSeconds: 30 });
    expect(calls).toEqual([
      'saveAndShutdown:30',
      'powerOff:container-1:graceful',
      'exportState:container-1',
      'archive.save:pal',
      'destroy:container-1',
    ]);
    expect(rec.saved).toBe(exported); // the exported blob is exactly what gets archived
    expect(ctx).toEqual({ spec }); // handle dropped — nothing is provisioned anymore
  });

  it('throws when there is no provisioned handle', async () => {
    const { ports, calls } = makePorts(blobOf('a'), blobOf('b'));
    await expect(hibernate(ports, { spec }, { archiveId: 'pal', graceSeconds: 30 })).rejects.toThrow(/handle/);
    expect(calls).toEqual([]); // nothing ran — the handle check precedes the save
  });
});

describe('coldStore', () => {
  it('powers off, exports, archives, then destroys — no game save (the server is already stopped)', async () => {
    const exported = blobOf('world');
    const { ports, calls, rec } = makePorts(exported, blobOf('unused'));
    const ctx = await coldStore(ports, { spec, handle }, { archiveId: 'pal' });
    expect(calls).toEqual([
      'powerOff:container-1:graceful',
      'exportState:container-1',
      'archive.save:pal',
      'destroy:container-1',
    ]);
    expect(rec.saved).toBe(exported); // the exported blob is exactly what gets archived
    expect(ctx).toEqual({ spec }); // handle dropped — nothing is provisioned anymore
  });

  it('throws when there is no provisioned handle', async () => {
    const { ports, calls } = makePorts(blobOf('a'), blobOf('b'));
    await expect(coldStore(ports, { spec }, { archiveId: 'pal' })).rejects.toThrow(/handle/);
    expect(calls).toEqual([]); // nothing ran
  });
});

describe('wake', () => {
  it('loads, provisions, imports, then powers on — strictly in order (archive first, ADR 0006 amendment)', async () => {
    const stored = blobOf('world');
    const { ports, calls, rec } = makePorts(blobOf('unused'), stored);
    const ctx = await wake(ports, { spec }, { archiveId: 'pal' });
    expect(calls).toEqual([
      'archive.load:pal',
      'provision:palworld',
      'importState:container-1',
      'powerOn:container-1',
    ]);
    expect(rec.imported).toBe(stored); // the archived blob is exactly what gets restored
    expect(ctx).toEqual({ spec, handle }); // carries the fresh handle
  });

  it('provisions NOTHING when the archive is missing (a failed wake must not orphan compute)', async () => {
    const { ports, calls } = makePorts(blobOf('a'), blobOf('b'));
    ports.archive.load = () => Promise.reject(new Error("archive 'pal' not found"));
    await expect(wake(ports, { spec }, { archiveId: 'pal' })).rejects.toThrow(/not found/);
    expect(calls).toEqual([]); // fail-fast: no VM, no disk, nothing to clean up or bill
  });
});
