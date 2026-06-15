// FakeArchive — in-memory ArchivePort. Stores each blob as collected bytes so save→load round-trips
// faithfully; records calls so tests can assert orchestration.

import type { ArchiveHandle, ArchivePort, StateBlob } from '@bonfire/core';

export class FakeArchive implements ArchivePort {
  private readonly store = new Map<string, Uint8Array[]>();

  readonly calls: { save: string[]; load: string[]; exists: string[]; remove: string[] } = {
    save: [],
    load: [],
    exists: [],
    remove: [],
  };

  async save(id: string, data: StateBlob): Promise<ArchiveHandle> {
    this.calls.save.push(id);
    const chunks: Uint8Array[] = [];
    for await (const chunk of data) chunks.push(chunk);
    this.store.set(id, chunks);
    return { id };
  }

  async load(id: string): Promise<StateBlob> {
    this.calls.load.push(id);
    const chunks = this.store.get(id);
    if (chunks === undefined) throw new Error(`FakeArchive: no archive '${id}'`);
    return (async function* () {
      yield* chunks;
    })();
  }

  async exists(id: string): Promise<boolean> {
    this.calls.exists.push(id);
    return this.store.has(id);
  }

  async remove(id: string): Promise<void> {
    this.calls.remove.push(id);
    this.store.delete(id);
  }
}
