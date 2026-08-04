// Reusable ComputePort contract. The SAME battery runs against FakeCompute (unit) and the real
// DockerCompute (integration), so the abstraction stays honest. `makeSubject` returns a fresh,
// un-provisioned port each call.

import { afterEach, describe, expect, it } from 'vitest';
import type { ComputePort, ComputeSpec, StateBlob } from '@bonfire/core';

const defaultSpec: ComputeSpec = { name: 'contract', image: 'img:latest', env: {}, ports: [], volumes: [] };

export interface ComputeContractOptions {
  // Spec to provision with. The default uses a placeholder image (fine for fakes); a real adapter
  // must pass a real, long-running image.
  spec?: ComputeSpec;
  // Per-test cleanup (e.g. remove the real container) so each test starts from a clean slate.
  afterEach?: () => Promise<void> | void;
  // Whether the impl implements the decoupled-persistence pair exportState/importState (ADR 0006).
  // Defaults to true: every production-bound ComputePort must round-trip its durable state, so the
  // round-trip test runs unless an impl explicitly opts out (e.g. an adapter still shipping stubs).
  supportsPersistence?: boolean;
}

// Buffer a streamed blob into a single contiguous Uint8Array so it survives a (single-use) stream and
// can be replayed/compared.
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

// Re-wrap buffered bytes as a fresh StateBlob for a second consumer (importState).
function replay(bytes: Uint8Array): StateBlob {
  return (async function* () {
    yield bytes;
  })();
}

export function computeContract(
  name: string,
  makeSubject: () => ComputePort | Promise<ComputePort>,
  opts: ComputeContractOptions = {},
): void {
  const spec = opts.spec ?? defaultSpec;
  describe(`ComputePort contract — ${name}`, () => {
    const cleanup = opts.afterEach;
    if (cleanup) afterEach(cleanup);

    it('provision yields a usable handle and a non-Absent state', async () => {
      const compute = await makeSubject();
      const handle = await compute.provision(spec);
      expect(handle.id).toBeTruthy();
      expect((await compute.getState(handle)).tag).not.toBe('Absent');
    });

    it('provision is idempotent: re-provisioning adopts the existing resource without disturbing it', async () => {
      // The domain re-emits Provision on every Kindle from DARK, so a re-kindle over a resource an
      // auto-rest left behind must NOT fail (Docker 409 / GCE ALREADY_EXISTS) — it must adopt it.
      // Adoption returns a handle to the SAME resource and leaves its lifecycle untouched: provision a
      // running resource again and it stays Running (never torn down and recreated, which would drop
      // the world). ADR 0020.
      const compute = await makeSubject();
      const first = await compute.provision(spec);
      await compute.powerOn(first);
      const again = await compute.provision(spec);
      expect(again.id).toBe(first.id);
      expect((await compute.getState(again)).tag).toBe('Running');
    });

    it('powerOn brings the resource to Running', async () => {
      const compute = await makeSubject();
      const handle = await compute.provision(spec);
      await compute.powerOn(handle);
      expect((await compute.getState(handle)).tag).toBe('Running');
    });

    it('powerOff leaves the resource not Running', async () => {
      const compute = await makeSubject();
      const handle = await compute.provision(spec);
      await compute.powerOn(handle);
      await compute.powerOff(handle);
      expect((await compute.getState(handle)).tag).not.toBe('Running');
    });

    it('surfaces an address on Running when the spec publishes a port (ADR 0008)', async () => {
      if (spec.ports.length === 0) return; // no published port -> no address to surface
      const compute = await makeSubject();
      const handle = await compute.provision(spec);
      await compute.powerOn(handle);
      const state = await compute.getState(handle);
      expect(state.tag).toBe('Running');
      if (state.tag === 'Running') expect(typeof state.address).toBe('string');
    });

    it('destroy removes the resource (getState -> Absent)', async () => {
      const compute = await makeSubject();
      const handle = await compute.provision(spec);
      await compute.destroy(handle);
      expect((await compute.getState(handle)).tag).toBe('Absent');
    });

    it('round-trips durable state across destroy + re-provision (ADR 0006)', async () => {
      if (opts.supportsPersistence === false) return; // impl declares no persistence yet — skip
      // The point of decoupled persistence: the save survives the resource being destroyed. Export the
      // state, tear the resource down, re-provision a fresh one, import the state back, and re-export —
      // the bytes must be reproduced. A throwing/absent or lossy export/import pair (or one that drops
      // the imported blob) fails here, which is exactly what the lifecycle-only contract missed.
      const compute = await makeSubject();
      const original = await compute.provision(spec);
      const exported = await collect(await compute.exportState(original));

      await compute.destroy(original);
      expect((await compute.getState(original)).tag).toBe('Absent');

      const restored = await compute.provision(spec);
      await compute.importState(restored, replay(exported));
      const reexported = await collect(await compute.exportState(restored));

      expect(reexported).toEqual(exported);
    });
  });
}
