// Pass-through validator for an exported StateBlob: the first 512-byte block must be a tar header
// (`ustar` magic at offset 257), or the stream fails LOUDLY before a byte is archived. Exists because
// the archive is the ONLY copy of a world the moment coldStore destroys the disk — a corrupted export
// must never be stored silently. Found live (2026-07-09): on a fresh Cloud Run instance, `gcloud
// compute ssh` ran ssh-keygen INSIDE the streaming child, and 532 bytes of keygen chatter (stdout,
// not stderr) landed as the head of the lpc world archive; the wake's tar then rejected the whole
// blob. The guard turns that class of corruption into an export failure that leaves the disk intact.

import type { StateBlob } from '@bonfire/core';

const TAR_BLOCK = 512;
const MAGIC_OFFSET = 257;
const MAGIC = [0x75, 0x73, 0x74, 0x61, 0x72]; // 'ustar'

// Wraps a blob, buffering only until the first full block is seen; every byte is yielded untouched.
// Early termination by the consumer propagates to the source (for-await calls its return()), so the
// source's own cleanup (e.g. the export's reader-worker teardown) still runs.
export function tarGuarded(source: StateBlob): StateBlob {
  return (async function* (): AsyncGenerator<Uint8Array> {
    let head: Uint8Array = new Uint8Array(0);
    let checked = false;
    for await (const chunk of source) {
      if (checked) {
        yield chunk;
        continue;
      }
      head = concat(head, chunk);
      if (head.length < TAR_BLOCK) continue;
      assertTarHead(head);
      checked = true;
      yield head;
    }
    // A stream shorter than one block cannot be a tar archive (an empty tar is >= 2 blocks of zeros).
    if (!checked) throw new Error(`GceCompute: exported stream is not a tar archive (only ${head.length} bytes)`);
  })();
}

function assertTarHead(head: Uint8Array): void {
  for (let i = 0; i < MAGIC.length; i++) {
    if (head[MAGIC_OFFSET + i] !== MAGIC[i]) {
      throw new Error(
        'GceCompute: exported stream is not a tar archive (no ustar magic in the first block) — refusing to archive it',
      );
    }
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
