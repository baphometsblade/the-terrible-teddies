import { describe, expect, it } from 'vitest';
import { nightCaption, nightTitle } from './nightTitle.js';

// A list row reads the names out of a stored log. What a log's `names` holds
// is a stranger's JSON until the server has looked at it, and a row from before
// it looked can hold anything: `'x'.join` is not a function, and an object is
// not a React child, so either took the whole list down.
describe('nightTitle', () => {
  it('joins the two names a night was played under', () => {
    expect(nightTitle(['Ada', 'Chuck'])).toBe('Ada · Chuck');
  });

  it('keeps to two, and to the ones that are names', () => {
    expect(nightTitle(['Ada', 'Bea', 'Cy'])).toBe('Ada · Bea');
    expect(nightTitle([1, 'Ada', {}, 'Bea', null, 'Cy'])).toBe('Ada · Bea');
    expect(nightTitle(['', 'Ada'])).toBe('Ada');
    expect(nightTitle(['Ada'])).toBe('Ada');
  });

  it('falls back to a night for anything that is not a list of names', () => {
    for (const names of [undefined, null, 'oops', 5, 0, true, {}, { 0: 'Ada', length: 1 }, [], [1, 2], [{}, null], ['', '']]) {
      expect(nightTitle(names), JSON.stringify(names)).toBe('A night');
    }
  });

  it('always answers with a string a page can draw', () => {
    for (const names of [undefined, 'oops', { join: () => 'pwned' }, ['Ada', { toString: () => 'x' }], new Array(3)]) {
      expect(typeof nightTitle(names)).toBe('string');
    }
  });

  it('captions a listed night with its kind and date', () => {
    expect(nightCaption({ names: ['Ada', 'Chuck'], kind: 'house', created_at: '2026-12-28T12:00:00Z' }))
      .toMatch(/^Ada · Chuck · House · /);
    expect(nightCaption({ names: ['Ada', 'Bea'], kind: 'pvp' })).toBe('Ada · Bea · Pub Brawl');
    expect(nightCaption({ names: 'oops', kind: 'nope' })).toBe('A night');
  });
});
