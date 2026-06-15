// ArchivePort — durable, compute-independent storage for the world save (the cold tier). Decouples
// state durability from compute lifecycle so the save is portable (migration) and the compute can be
// destroyed for near-zero idle cost. Impls: LocalArchive (filesystem), GcsArchive (bucket), and a
// FakeArchive in test-support. Source of truth for the signatures: docs/01-architecture.md + ADR 0006.

// A portable, streamed blob of bytes. Node-free on purpose (core has no deps): adapters concretise it
// with streams/Buffers/files. A Node Readable already satisfies this (it is an AsyncIterable<Buffer>).
export type StateBlob = AsyncIterable<Uint8Array>;

// Opaque, adapter-owned reference to a stored archive (object name/uri…). Only the adapter interprets it.
export interface ArchiveHandle {
  readonly id: string;
}

export interface ArchivePort {
  save(id: string, data: StateBlob): Promise<ArchiveHandle>;
  load(id: string): Promise<StateBlob>;
  exists(id: string): Promise<boolean>;
  remove(id: string): Promise<void>;
}
