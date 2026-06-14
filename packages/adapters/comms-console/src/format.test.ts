import { describe, expect, it } from 'vitest';
import { formatNotification } from './format.js';

describe('formatNotification', () => {
  it('formats StateChanged', () => {
    expect(formatNotification({ tag: 'StateChanged', from: 'Dark', to: 'Kindling' })).toBe(
      '[state] Dark -> Kindling',
    );
  });

  it('formats PlayersUpdate', () => {
    expect(formatNotification({ tag: 'PlayersUpdate', count: 3 })).toBe('[players] 3 online');
  });

  it('formats GoingDark', () => {
    expect(formatNotification({ tag: 'GoingDark', reason: 'idle' })).toBe('[going-dark] reason=idle');
  });

  it('formats Error', () => {
    expect(formatNotification({ tag: 'Error', message: 'boom' })).toBe('[error] boom');
  });
});
