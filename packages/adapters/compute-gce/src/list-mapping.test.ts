import { describe, expect, it } from 'vitest';
import { toServerInstance, type ListedInstance } from './list-mapping.js';

const TAG = 'bonfire-game';

function instance(overrides: Partial<ListedInstance> = {}): ListedInstance {
  return { name: 'palworld', status: 'RUNNING', tags: { items: [TAG] }, ...overrides };
}

describe('toServerInstance', () => {
  it('maps a tagged RUNNING instance to a running server', () => {
    expect(toServerInstance(instance(), TAG)).toEqual({ name: 'palworld', state: 'running' });
  });

  it('never carries stoppedAt on a running server, even if GCE kept one from a previous stop', () => {
    const inst = instance({ lastStopTimestamp: '2026-07-01T00:00:00Z' });
    expect(toServerInstance(inst, TAG)).toEqual({ name: 'palworld', state: 'running' });
  });

  it('maps TERMINATED to stopped with the parsed stop time', () => {
    const inst = instance({ status: 'TERMINATED', lastStopTimestamp: '2026-07-01T12:30:00Z' });
    expect(toServerInstance(inst, TAG)).toEqual({
      name: 'palworld',
      state: 'stopped',
      stoppedAt: new Date('2026-07-01T12:30:00Z'),
    });
  });

  it('maps SUSPENDED to stopped', () => {
    const inst = instance({ status: 'SUSPENDED', lastStopTimestamp: null });
    expect(toServerInstance(inst, TAG)).toEqual({ name: 'palworld', state: 'stopped' });
  });

  it('omits stoppedAt when the stop timestamp is missing or unparsable', () => {
    const missing = instance({ status: 'TERMINATED' });
    const empty = instance({ status: 'TERMINATED', lastStopTimestamp: '' });
    const garbage = instance({ status: 'TERMINATED', lastStopTimestamp: 'not-a-date' });
    for (const inst of [missing, empty, garbage]) {
      expect(toServerInstance(inst, TAG)).toEqual({ name: 'palworld', state: 'stopped' });
    }
  });

  it('maps transitional and unknown statuses to other', () => {
    for (const status of ['PROVISIONING', 'STAGING', 'STOPPING', 'REPAIRING', undefined, null]) {
      expect(toServerInstance(instance({ status }), TAG)).toEqual({ name: 'palworld', state: 'other' });
    }
  });

  it('ignores instances without the network tag (e.g. an ephemeral reader worker)', () => {
    expect(toServerInstance(instance({ tags: { items: ['something-else'] } }), TAG)).toBeNull();
    expect(toServerInstance(instance({ tags: { items: [] } }), TAG)).toBeNull();
    expect(toServerInstance(instance({ tags: { items: null } }), TAG)).toBeNull();
    expect(toServerInstance(instance({ tags: null }), TAG)).toBeNull();
    expect(toServerInstance(instance({ tags: undefined }), TAG)).toBeNull();
  });

  it('ignores a tagged instance without a usable name', () => {
    expect(toServerInstance(instance({ name: undefined }), TAG)).toBeNull();
    expect(toServerInstance(instance({ name: null }), TAG)).toBeNull();
    expect(toServerInstance(instance({ name: '' }), TAG)).toBeNull();
  });
});
