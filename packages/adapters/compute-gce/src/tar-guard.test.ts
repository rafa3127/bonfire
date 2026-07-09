import { describe, expect, it } from 'vitest';
import { tarGuarded } from './tar-guard.js';

// Source of truth: the 2026-07-09 live defect (hito-5 runbook) — ssh-keygen chatter prefixed an
// exported world archive. The guard must reject any stream whose first block is not a tar header,
// and must pass valid streams through byte-identical (the round-trip contract depends on it).

const TAR_BLOCK = 512;
const MAGIC_OFFSET = 257;

function tarHeadBlock(): Uint8Array {
  const block = new Uint8Array(TAR_BLOCK);
  block.set(new TextEncoder().encode('./'), 0); // member name, as GNU tar emits for `-C dir .`
  block.set(new TextEncoder().encode('ustar'), MAGIC_OFFSET);
  return block;
}

async function* chunksOf(bytes: Uint8Array, chunkSize: number): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < bytes.length; i += chunkSize) yield bytes.slice(i, i + chunkSize);
}

async function collect(blob: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const chunk of blob) parts.push(chunk);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe('tarGuarded', () => {
  it('passes a valid tar stream through byte-identical, even when chunks are smaller than a block', async () => {
    const payload = new Uint8Array([...tarHeadBlock(), ...new Uint8Array(300).fill(7)]);
    const out = await collect(tarGuarded(chunksOf(payload, 100)));
    expect(out).toEqual(payload);
  });

  it('passes a single-chunk valid stream through', async () => {
    const payload = tarHeadBlock();
    const out = await collect(tarGuarded(chunksOf(payload, payload.length)));
    expect(out).toEqual(payload);
  });

  it('rejects a stream whose first block carries no ustar magic (the keygen-chatter defect)', async () => {
    const chatter = new TextEncoder().encode('Generating public/private rsa key pair.\n'.repeat(20));
    const poisoned = new Uint8Array([...chatter, ...tarHeadBlock()]);
    await expect(collect(tarGuarded(chunksOf(poisoned, 128)))).rejects.toThrow(/not a tar archive.*refusing/);
  });

  it('rejects a stream shorter than one tar block', async () => {
    await expect(collect(tarGuarded(chunksOf(new Uint8Array(100), 50)))).rejects.toThrow(/only 100 bytes/);
  });

  it('rejects an empty stream', async () => {
    await expect(collect(tarGuarded(chunksOf(new Uint8Array(0), 1)))).rejects.toThrow(/only 0 bytes/);
  });

  it('yields nothing before the first block is validated (no poisoned bytes escape)', async () => {
    const chatter = new Uint8Array(TAR_BLOCK).fill(0x41); // 512 bytes of 'A': full block, wrong magic
    const seen: Uint8Array[] = [];
    await expect(
      (async () => {
        for await (const chunk of tarGuarded(chunksOf(chatter, 64))) seen.push(chunk);
      })(),
    ).rejects.toThrow(/not a tar archive/);
    expect(seen).toEqual([]);
  });

  it('propagates early termination to the source so its cleanup runs', async () => {
    let finallyRan = false;
    async function* source(): AsyncGenerator<Uint8Array> {
      try {
        yield tarHeadBlock();
        yield new Uint8Array(1000).fill(1);
        yield new Uint8Array(1000).fill(2);
      } finally {
        finallyRan = true;
      }
    }
    for await (const chunk of tarGuarded(source())) {
      void chunk;
      break; // abandon after the first chunk
    }
    expect(finallyRan).toBe(true);
  });
});
