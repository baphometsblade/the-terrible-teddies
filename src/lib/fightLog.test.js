import { describe, expect, it } from 'vitest';
import {
  busiestNight, chalkUp, currentRun, deckKey, deckRecord, FIGHT_LOG_MAX, fightRow, nightOf, normalizeFightLog,
  RATE_MIN_FIGHTS, splitBy, tally, winningBear,
} from './fightLog';

const at = (y, m, d, h = 21, min = 0) => Math.floor(new Date(y, m - 1, d, h, min).getTime() / 1000);
const row = (w, more = {}) => ({ t: at(2026, 12, 1), w, m: 'house', d: 'easy', n: 8, h: w ? 12 : 0, ...more });
const run = (...results) => results.map((w) => row(w));

describe('a row', () => {
  it('holds what the board knew, in as few letters as it can', () => {
    const made = fightRow(true, {
      at: at(2026, 12, 19, 21, 40) * 1000 + 999,
      mode: 'nightly', difficulty: 'hard', rule: 'boss', turns: 9, health: 12, bear: 'ck-rita', deck: [3, 1, 2],
    });
    expect(made).toEqual({
      t: at(2026, 12, 19, 21, 40), w: 1, m: 'nightly', d: 'hard', r: 'boss', n: 9, h: 12, b: 'ck-rita', k: deckKey([1, 2, 3]),
    });
  });

  it('leaves out what it was not told, and the standard rule, rather than guess', () => {
    expect(fightRow(false, { at: 5000, rule: 'standard', mode: 'house' })).toEqual({ t: 5, w: 0, m: 'house' });
    expect(fightRow(false, undefined)).toEqual({ t: expect.any(Number), w: 0 });
    // Nobody gives up a fight they won.
    expect(fightRow(true, { at: 5000, quit: true })).toEqual({ t: 5, w: 1 });
    expect(fightRow(false, { at: 5000, quit: true, health: -3 })).toEqual({ t: 5, w: 0, h: 0, q: 1 });
  });

  it('is the same row after the account has had it', () => {
    const made = fightRow(false, { mode: 'house', difficulty: 'hard', rule: 'rough', turns: 4, health: 18, bear: 7, deck: [1], quit: true });
    const back = JSON.parse(JSON.stringify(made));
    expect(JSON.stringify(normalizeFightLog([back]))).toBe(JSON.stringify([made]));
    // jsonb hands its keys back in its own order, and the row still reads the same.
    const shuffled = Object.fromEntries(Object.entries(back).reverse());
    expect(JSON.stringify(normalizeFightLog([shuffled]))).toBe(JSON.stringify([made]));
  });
});

describe('the log', () => {
  it('keeps the newest thirty, newest last, and never changes the list it is given', () => {
    let log = [];
    for (let i = 1; i <= FIGHT_LOG_MAX + 5; i += 1) {
      const before = log;
      const held = JSON.stringify(before);
      log = chalkUp(log, i % 2 === 0, { at: i * 1000 });
      expect(JSON.stringify(before)).toBe(held);
      expect(log).not.toBe(before);
    }
    expect(log).toHaveLength(FIGHT_LOG_MAX);
    expect(log[0].t).toBe(6);
    expect(log.at(-1)).toEqual({ t: FIGHT_LOG_MAX + 5, w: 0 });
  });

  it.each([[undefined], [null], ['nope'], [7], [{}], [{ length: 3 }]])('is empty for %o', (junk) => {
    expect(normalizeFightLog(junk)).toEqual([]);
    expect(chalkUp(junk, true, { at: 1000 })).toEqual([{ t: 1, w: 1 }]);
  });

  it('drops a row that says neither when nor who, and the parts of one that make no sense', () => {
    expect(normalizeFightLog([
      null, 'x', [], {}, { t: 5 }, { w: 1 }, { t: 0, w: 1 }, { t: 1.5, w: 1 }, { t: 'soon', w: 1 }, { t: 5, w: 'yes' },
      { t: 9e99, w: 1 },
      { t: 6, w: 1, m: 'casino', d: 'nightmare', r: '<b>', n: 'many', h: NaN, b: '<img>', k: 'NOT A KEY', q: 1, extra: 'x'.repeat(5000) },
      { t: 7, w: 0, m: 'pub', n: 5000, h: 1e9, b: -4, q: true },
    ])).toEqual([{ t: 6, w: 1 }, { t: 7, w: 0, m: 'pub', n: 999, h: 999, q: 1 }]);
  });

  it('settles: a repaired log is not repaired again', () => {
    const once = normalizeFightLog([{ w: true, t: 6, h: 3.4, n: 2 }, { q: 1, w: 0, t: 7, r: 'boss' }]);
    expect(normalizeFightLog(once)).toEqual(once);
    expect(JSON.stringify(normalizeFightLog(once))).toBe(JSON.stringify(once));
  });

  it('is small: a full one is under 4 kB', () => {
    const full = Array.from({ length: FIGHT_LOG_MAX }, (_, i) => fightRow(false, {
      at: Date.now() + i, mode: 'practice', difficulty: 'normal', rule: 'twoDrink', turns: 99, health: 30, bear: 'lo-last-pour', deck: [1, i], quit: true,
    }));
    expect(JSON.stringify(full).length).toBeLessThan(4096);
  });
});

describe('a deck key', () => {
  it('is the deck, not the order it was built in', () => {
    expect(deckKey([1, 2, 'ck-rita', 30])).toBe(deckKey([30, 'ck-rita', 2, 1]));
    expect(deckKey([1, 2])).not.toBe(deckKey([1, 2, 2]));
    expect(deckKey([1, 23])).not.toBe(deckKey([12, 3]));
    expect(deckKey([1])).toMatch(/^[a-z0-9]{1,7}$/);
  });
  it('is nothing for no deck', () => {
    for (const none of [null, undefined, [], 'deck']) expect(deckKey(none)).toBeNull();
  });
});

describe('what the slate works out', () => {
  it('shows no rate until there are enough fights behind it', () => {
    expect(tally([])).toEqual({ fights: 0, won: 0, lost: 0, rate: null });
    expect(tally(run(...Array(RATE_MIN_FIGHTS - 1).fill(1))).rate).toBeNull();
    expect(tally(run(1, 1, 0, 0, 1))).toEqual({ fights: 5, won: 3, lost: 2, rate: 60 });
  });

  it('splits by a fact, in the order asked, and leaves out what was never played', () => {
    const rows = [row(1, { d: 'hard' }), row(0, { d: 'hard' }), row(1), { t: 5, w: 1, m: 'ladder' }];
    expect(splitBy(rows, 'd', ['easy', 'normal', 'hard'])).toEqual([
      { id: 'easy', fights: 1, won: 1, lost: 0, rate: null },
      { id: 'hard', fights: 2, won: 1, lost: 1, rate: null },
    ]);
    expect(splitBy(rows, 'm', ['ladder', 'house']).map((part) => [part.id, part.fights])).toEqual([['ladder', 1], ['house', 3]]);
  });

  it('counts the run the log ends on', () => {
    expect(currentRun([])).toBeNull();
    expect(currentRun(run(0, 1, 1, 1))).toEqual({ won: true, run: 3 });
    expect(currentRun(run(1, 1, 0))).toEqual({ won: false, run: 1 });
    expect(currentRun(run(1, 1))).toEqual({ won: true, run: 2 });
  });

  it('names the bear that was best in the most wins, and the latest of two that tie', () => {
    expect(winningBear(run(1, 0))).toBeNull();
    // A bear that is best in a fight you lost has not won you one.
    expect(winningBear([row(0, { b: 9 }), row(0, { b: 9 }), row(1, { b: 4 })])).toEqual({ id: 4, wins: 1, named: 1 });
    expect(winningBear([row(1, { b: 4 }), row(1, { b: 'ck-rita' }), row(1, { b: 4 }), row(1)])).toEqual({ id: 4, wins: 2, named: 3 });
    expect(winningBear([row(1, { b: 4 }), row(1, { b: 5 })]).id).toBe(5);
    expect(winningBear([row(1, { b: 5 }), row(1, { b: 4 }), row(1, { b: 4 }), row(1, { b: 5 }), row(1, { b: 4 }), row(1, { b: 5 })]).id).toBe(5);
  });

  it('gives a fight after midnight to the night before', () => {
    expect(nightOf(at(2026, 12, 19, 23, 59))).toEqual(new Date(2026, 11, 19));
    expect(nightOf(at(2026, 12, 20, 0, 30))).toEqual(new Date(2026, 11, 19));
    expect(nightOf(at(2026, 12, 20, 4, 59))).toEqual(new Date(2026, 11, 19));
    expect(nightOf(at(2026, 12, 20, 5, 0))).toEqual(new Date(2026, 11, 20));
    expect(nightOf(at(2027, 1, 1, 1, 0))).toEqual(new Date(2026, 11, 31));
  });

  it('finds the busiest night, the latest of two that tie, and none while no night has had two', () => {
    const night = (day, w = 1, h = 21) => row(w, { t: at(2026, 12, day, h) });
    expect(busiestNight([])).toBeNull();
    expect(busiestNight([night(1), night(2), night(3)])).toBeNull();
    expect(busiestNight([night(1), night(1, 0), night(3), night(4, 1, 1)])).toEqual({
      night: new Date(2026, 11, 3), fights: 2, won: 2, lost: 0, rate: null,
    });
    expect(busiestNight([night(1), night(1, 0), night(1), night(3), night(3)]).night).toEqual(new Date(2026, 11, 1));
  });

  it('finds a deck by its cards, and says nothing for one that has not fought', () => {
    const rows = [row(1, { k: deckKey([1, 2]) }), row(0, { k: deckKey([2, 1]) }), row(1, { k: deckKey([5]) }), row(1)];
    expect(deckRecord(rows, [2, 1])).toEqual({ fights: 2, won: 1, lost: 1, rate: null });
    expect(deckRecord(rows, [9])).toBeNull();
    expect(deckRecord(rows, [])).toBeNull();
  });
});
