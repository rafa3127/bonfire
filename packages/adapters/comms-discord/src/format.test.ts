import { describe, expect, it } from 'vitest';
import { formatNotification } from './format.js';

describe('formatNotification', () => {
  it('formats StateChanged', () => {
    expect(formatNotification({ tag: 'StateChanged', from: 'Dark', to: 'Kindling' })).toBe(
      '🔥 State: `Dark` → `Kindling`',
    );
  });

  it('formats PlayersUpdate', () => {
    expect(formatNotification({ tag: 'PlayersUpdate', count: 3 })).toBe('🎮 Players online: 3');
  });

  it('formats GoingDark', () => {
    expect(formatNotification({ tag: 'GoingDark', reason: 'idle' })).toBe(
      '🌑 Going dark — reason: idle',
    );
  });

  it('formats Error', () => {
    expect(formatNotification({ tag: 'Error', message: 'boom' })).toBe('⚠️ Error: boom');
  });
});
