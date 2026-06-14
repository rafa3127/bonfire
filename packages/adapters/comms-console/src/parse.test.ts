import { describe, expect, it } from 'vitest';
import { parseInboundCommand } from './parse.js';

describe('parseInboundCommand', () => {
  it('maps known verbs, case- and whitespace-insensitive', () => {
    expect(parseInboundCommand('kindle')).toEqual({ tag: 'Kindle' });
    expect(parseInboundCommand('  REST ')).toEqual({ tag: 'Rest' });
    expect(parseInboundCommand('Status')).toEqual({ tag: 'Status' });
    expect(parseInboundCommand('who')).toEqual({ tag: 'Who' });
    expect(parseInboundCommand('WATCH')).toEqual({ tag: 'Watch' });
  });

  it('returns null for blank or unknown lines', () => {
    expect(parseInboundCommand('')).toBeNull();
    expect(parseInboundCommand('   ')).toBeNull();
    expect(parseInboundCommand('foobar')).toBeNull();
  });
});
