import { describe, expect, it } from 'vitest';
import {
  REFUSED_LINE, SERVER_LINE, SLOW_LINE, refusalNotice, seatNames,
} from './lines.js';
import { safeName } from '../social/ladder.js';

describe('what the bar says to a refused move', () => {
  it('has a line of its own for a move that came too fast', () => {
    expect(refusalNotice({ ok: false, error: 'slow' })).toBe(SLOW_LINE);
    // The budget wins over a message that happens to ride along with it.
    expect(refusalNotice({ ok: false, error: 'slow', message: 'raw words' })).toBe(SLOW_LINE);
  });

  it('shows a message the server wrote, and otherwise the plain refusal', () => {
    expect(refusalNotice({ ok: false, error: 'deck', message: 'That deck has a card you cannot field.' }))
      .toBe('That deck has a card you cannot field.');
    expect(refusalNotice({ ok: false, error: 'illegal' })).toBe(REFUSED_LINE);
  });

  it('says the bar had a problem when that is all an answer says', () => {
    // A thrown error answers a bare 'server', and so does a body that is not JSON.
    expect(refusalNotice({ ok: false, error: 'server' })).toBe(SERVER_LINE);
    expect(refusalNotice({ ok: false, error: 'server', message: SERVER_LINE })).toBe(SERVER_LINE);
  });

  it('has nothing to say to an answer that says nothing', () => {
    expect(refusalNotice(null)).toBe('');
    expect(refusalNotice(undefined)).toBe('');
    expect(refusalNotice({})).toBe('');
  });

  it('keeps the House voice: deadpan, one short plain sentence or two, no raised voice', () => {
    for (const line of [SLOW_LINE, REFUSED_LINE, SERVER_LINE]) {
      expect(line).not.toMatch(/!/);
      expect(line).toBe(line.trim());
      expect(line.length).toBeLessThanOrEqual(60);
    }
    // It says what to do, not just that something went wrong.
    expect(SLOW_LINE).toMatch(/try that again/i);
    expect(SERVER_LINE).toMatch(/try again/i);
  });
});

describe('the two names a match is opened under', () => {
  it('leaves two different names alone', () => {
    expect(seatNames('Ada', 'Bea')).toEqual(['Ada', 'Bea']);
  });

  it('tells two of the same apart, however they are cased, in a name a seat may hold', () => {
    for (const [a, b] of [
      ['Fresh Meat', 'Fresh Meat'], ['BRUNO', 'bruno'], ['A rival', 'A rival'],
      ['Twenty Four Characters X', 'twenty four characters x'], ['Fifteen letters', 'Fifteen letters'],
    ]) {
      const [first, second] = seatNames(a, b);
      expect(first).toBe(a);
      expect(second.toLowerCase()).not.toBe(first.toLowerCase());
      expect(safeName(second, null), second).toBe(second);
    }
    expect(seatNames('Fresh Meat', 'Fresh Meat')).toEqual(['Fresh Meat', 'The Other Fresh Meat']);
  });
});
