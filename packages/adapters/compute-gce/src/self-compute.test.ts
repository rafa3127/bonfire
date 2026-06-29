import { describe, expect, it } from 'vitest';
import type { ComputeHandle, ComputePort, ComputeSpec, ComputeState, StateBlob } from '@bonfire/core';
import { SelfCompute } from './self-compute.js';

const SELF = { id: 'palworld' };
const spec: ComputeSpec = { name: 'ignored', image: 'img:latest', env: {}, ports: [], volumes: [] };

// A minimal recording delegate: SelfCompute deliberately bypasses provision/powerOn, so we assert
// purely on which delegate methods it forwards to (and with what arguments).
class SpyCompute implements ComputePort {
  readonly calls: { powerOff: Array<{ id: string; forced?: boolean }>; getState: string[]; provision: number; powerOn: number } = {
    powerOff: [],
    getState: [],
    provision: 0,
    powerOn: 0,
  };
  readonly state: ComputeState = { tag: 'Running', health: 'healthy', address: '1.2.3.4:8211' };

  provision(_spec: ComputeSpec): Promise<ComputeHandle> {
    this.calls.provision += 1;
    return Promise.resolve({ id: 'should-not-be-used' });
  }
  powerOn(_handle: ComputeHandle): Promise<void> {
    this.calls.powerOn += 1;
    return Promise.resolve();
  }
  powerOff(handle: ComputeHandle, opts?: { forced?: boolean }): Promise<void> {
    this.calls.powerOff.push({ id: handle.id, forced: opts?.forced });
    return Promise.resolve();
  }
  getState(handle: ComputeHandle): Promise<ComputeState> {
    this.calls.getState.push(handle.id);
    return Promise.resolve(this.state);
  }
  destroy(_handle: ComputeHandle): Promise<void> {
    return Promise.resolve();
  }
  exportState(_handle: ComputeHandle): Promise<StateBlob> {
    return Promise.resolve((async function* () {})());
  }
  importState(_handle: ComputeHandle, _data: StateBlob): Promise<void> {
    return Promise.resolve();
  }
}

function make() {
  const delegate = new SpyCompute();
  const self = new SelfCompute(delegate, SELF);
  return { delegate, self };
}

describe('SelfCompute', () => {
  it('provision is a no-op that returns the self handle (adopts the running VM)', async () => {
    const { delegate, self } = make();
    expect(await self.provision(spec)).toEqual(SELF);
    expect(delegate.calls.provision).toBe(0); // nothing was actually provisioned
  });

  it('powerOn is a no-op (the game container is already running)', async () => {
    const { delegate, self } = make();
    await self.powerOn(SELF);
    expect(delegate.calls.powerOn).toBe(0);
  });

  it('powerOff delegates (instances.stop on self), passing the forced flag through', async () => {
    const { delegate, self } = make();
    await self.powerOff(SELF, { forced: true });
    expect(delegate.calls.powerOff).toEqual([{ id: 'palworld', forced: true }]);
  });

  it('powerOff without options still delegates', async () => {
    const { delegate, self } = make();
    await self.powerOff(SELF);
    expect(delegate.calls.powerOff).toEqual([{ id: 'palworld', forced: undefined }]);
  });

  it('getState delegates to observe the real instance', async () => {
    const { delegate, self } = make();
    const state = await self.getState(SELF);
    expect(delegate.calls.getState).toEqual(['palworld']);
    expect(state).toEqual({ tag: 'Running', health: 'healthy', address: '1.2.3.4:8211' });
  });

  it('refuses to destroy itself (hibernate is external; ADR 0010 D2/D4)', async () => {
    const { self } = make();
    await expect(self.destroy(SELF)).rejects.toThrow(/must not destroy itself/);
  });

  it('refuses to export its own state (hibernate is external; ADR 0010 D2)', async () => {
    const { self } = make();
    await expect(self.exportState(SELF)).rejects.toThrow(/must not export/);
  });

  it('refuses to import state into itself (wake is external; ADR 0010 D2)', async () => {
    const { self } = make();
    await expect(self.importState(SELF, (async function* () {})())).rejects.toThrow(/must not import/);
  });
});
