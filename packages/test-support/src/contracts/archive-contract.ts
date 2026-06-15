// Reusable ArchivePort contract. The SAME battery runs against FakeArchive (unit) and the real
// LocalArchive / GcsArchive, so the abstraction stays honest. `makeSubject` returns a fresh,
// empty archive each call.

import { afterEach, describe, expect, it } from 'vitest';
import type { ArchivePort, StateBlob } from '@bonfire/core';

async function* blobOf(bytes: Uint8Array): StateBlob {
  yield bytes;
}

async function collect(blob: StateBlob): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of blob) chunks.push(chunk);
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export interface ArchiveContractOptions {
  // Per-test cleanup (e.g. remove the real directory/bucket prefix) so each test starts clean.
  afterEach?: () => Promise<void> | void;
}

export function archiveContract(
  name: string,
  makeSubject: () => ArchivePort | Promise<ArchivePort>,
  opts: ArchiveContractOptions = {},
): void {
  describe(`ArchivePort contract — ${name}`, () => {
    const cleanup = opts.afterEach;
    if (cleanup) afterEach(cleanup);

    it('save then load round-trips the exact bytes', async () => {
      const archive = await makeSubject();
      const data = new Uint8Array([1, 2, 3, 4, 5]);
      const handle = await archive.save('world', blobOf(data));
      expect(handle.id).toBeTruthy();
      expect(await collect(await archive.load('world'))).toEqual(data);
    });

    it('exists reflects presence', async () => {
      const archive = await makeSubject();
      expect(await archive.exists('world')).toBe(false);
      await archive.save('world', blobOf(new Uint8Array([1])));
      expect(await archive.exists('world')).toBe(true);
    });

    it('remove deletes the archive', async () => {
      const archive = await makeSubject();
      await archive.save('world', blobOf(new Uint8Array([1])));
      await archive.remove('world');
      expect(await archive.exists('world')).toBe(false);
    });

    it('remove of a missing id is a no-op (idempotent)', async () => {
      const archive = await makeSubject();
      await expect(archive.remove('nope')).resolves.toBeUndefined();
    });

    it('save overwrites an existing id', async () => {
      const archive = await makeSubject();
      await archive.save('world', blobOf(new Uint8Array([1])));
      await archive.save('world', blobOf(new Uint8Array([9, 9])));
      expect(await collect(await archive.load('world'))).toEqual(new Uint8Array([9, 9]));
    });

    it('load of a missing id rejects', async () => {
      const archive = await makeSubject();
      await expect(archive.load('ghost')).rejects.toThrow();
    });
  });
}
