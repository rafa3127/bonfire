import { describe, expect, it } from 'vitest';
import { toComputeState } from './mapping.js';

describe('toComputeState (GCE)', () => {
  it('PROVISIONING / STAGING map to Starting', () => {
    expect(toComputeState('PROVISIONING')).toEqual({ tag: 'Starting' });
    expect(toComputeState('STAGING')).toEqual({ tag: 'Starting' });
  });

  it('RUNNING maps to healthy Running, with the address when one is known', () => {
    expect(toComputeState('RUNNING')).toEqual({ tag: 'Running', health: 'healthy' });
    expect(toComputeState('RUNNING', '203.0.113.5:8211')).toEqual({
      tag: 'Running',
      health: 'healthy',
      address: '203.0.113.5:8211',
    });
  });

  it('STOPPING / SUSPENDING are transitional -> Running (not yet stopped)', () => {
    expect(toComputeState('STOPPING')).toEqual({ tag: 'Running', health: 'unhealthy' });
    expect(toComputeState('SUSPENDING')).toEqual({ tag: 'Running', health: 'unhealthy' });
  });

  it('TERMINATED / SUSPENDED map to Stopped', () => {
    expect(toComputeState('TERMINATED')).toEqual({ tag: 'Stopped' });
    expect(toComputeState('SUSPENDED')).toEqual({ tag: 'Stopped' });
  });

  it('REPAIRING maps to Failed', () => {
    expect(toComputeState('REPAIRING')).toEqual({ tag: 'Failed', reason: 'instance is REPAIRING' });
  });

  it('unknown and undefined statuses map to Failed', () => {
    expect(toComputeState('WEIRD')).toEqual({ tag: 'Failed', reason: "unknown GCE status 'WEIRD'" });
    expect(toComputeState(undefined)).toEqual({ tag: 'Failed', reason: "unknown GCE status 'undefined'" });
  });
});
