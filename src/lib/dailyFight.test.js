import { describe, it, expect } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import {
  MODIFIERS, CREWS, dailyFightFor, resolveCrew, localDateKey, nextDailyRecord, nightlyReturn, shouldFatigue, previousLocalDate,
  NIGHTLY_MILESTONES, NIGHTLY_EVERY, NIGHTLY_BADGE_MAX, NIGHTLY_LINE_MAX, NIGHTLY_NEXT_MAX,
  nightlyMilestone, nextNightlyMilestone, liveNightlyStreak, nightlyNextLine, packWords,
} from './dailyFight';

describe('the nightly fight', () => {
  it('is the same fight for a calendar day, and a different one when the day moves', () => {
    const night = new Date(2026, 10, 6, 23, 30);
    const later = new Date(2026, 10, 6, 23, 59);
    const tomorrow = new Date(2026, 10, 7, 0, 5);
    const a = dailyFightFor(night);
    const b = dailyFightFor(later);
    expect(a.key).toBe(b.key);
    expect(a.modifier.id).toBe(b.modifier.id);
    expect(a.crew.id).toBe(b.crew.id);
    expect(resolveCrew(a.crew, ALL_CARDS)).toHaveLength(8);
    expect(resolveCrew(a.crew, ALL_CARDS).every(Boolean)).toBe(true);
    expect(dailyFightFor(tomorrow).key).not.toBe(a.key);
  });

  it('keeps the rules plain and the joke off the exclamation mark', () => {
    for (const mod of MODIFIERS) {
      expect(mod.rules).not.toMatch(/!/);
      expect(mod.flavour).not.toMatch(/!/);
      expect(mod.rules.length).toBeGreaterThan(10);
    }
    for (const crew of CREWS) {
      expect(crew.cards).toHaveLength(8);
      for (const id of crew.cards) expect(ALL_CARDS.some((card) => card.id === id), String(id)).toBe(true);
    }
  });

  it('dates yesterday in local time', () => {
    expect(previousLocalDate('2026-03-01')).toBe('2026-02-28');
    expect(localDateKey(new Date(2026, 0, 2, 1))).toBe('2026-01-02');
  });

  it('ticks fatigue when the deck is empty or the clock has started, and only once', () => {
    expect(shouldFatigue({ deckEmpty: true, turn: 3, fatigueFromTurn: 8 })).toBe(true);
    expect(shouldFatigue({ deckEmpty: false, turn: 7, fatigueFromTurn: 8 })).toBe(false);
    expect(shouldFatigue({ deckEmpty: false, turn: 8, fatigueFromTurn: 8 })).toBe(true);
    expect(shouldFatigue({ deckEmpty: true, turn: 9, fatigueFromTurn: 8 })).toBe(true);
  });

  it('counts a streak in local nights and will not book tonight twice', () => {
    const first = nextDailyRecord({}, true, '2026-11-06');
    expect(first).toMatchObject({ dailyKey: '2026-11-06', dailyResult: 'win', dailyStreak: 1, dailyBest: 1 });
    const second = nextDailyRecord(first, true, '2026-11-07');
    expect(second.dailyStreak).toBe(2);
    expect(second.dailyBest).toBe(2);
    expect(nextDailyRecord(second, true, '2026-11-07')).toBeNull();
    const skipped = nextDailyRecord(second, true, '2026-11-09');
    expect(skipped.dailyStreak).toBe(1);
    const loss = nextDailyRecord(second, false, '2026-11-08');
    expect(loss).toMatchObject({ dailyResult: 'loss', dailyStreak: 0, dailyBest: 2 });
  });

  it('tells a finished night when to come back, and leaves an open night open', () => {
    const key = '2026-11-06';
    expect(nightlyReturn({}, key)).toEqual({ badge: 'Open', line: null });
    expect(nightlyReturn({ dailyKey: key, dailyResult: 'win', dailyStreak: 1 }, key)).toEqual({
      badge: '1 streak',
      line: 'Tonight is on the books. The seat is cold until tomorrow.',
    });
    expect(nightlyReturn({ dailyKey: key, dailyResult: 'win', dailyStreak: 4 }, key).badge).toBe('4 streak');
    expect(nightlyReturn({ dailyKey: key, dailyResult: 'win', dailyStreak: 4 }, key).line).toBe('Streak 4. The seat is cold until tomorrow.');
    const loss = nightlyReturn({ dailyKey: key, dailyResult: 'loss', dailyStreak: 0 }, key);
    expect(loss.badge).toBe('Tomorrow');
    expect(loss.line.startsWith('You sat tonight. Come back tomorrow.')).toBe(true);
    expect(loss.badge).not.toBe('Sat');
    // Another night's result is not tonight's: the night is open.
    expect(nightlyReturn({ dailyKey: previousLocalDate(key), dailyResult: 'loss', dailyStreak: 0 }, key).badge).toBe('Open');
    for (const spoken of [nightlyReturn({ dailyKey: key, dailyResult: 'win', dailyStreak: 3 }, key), loss]) {
      expect(spoken.line).not.toMatch(/!/);
    }
  });
});

describe('the nightly streak pays', () => {
  const TONIGHT = '2026-11-07';
  const YESTERDAY = previousLocalDate(TONIGHT);
  const TWO_BACK = previousLocalDate(YESTERDAY);

  it('pays at 3 and 7, then every 7th night, and nothing in between', () => {
    expect(NIGHTLY_MILESTONES.map((m) => m.night)).toEqual([3, 7]);
    expect(NIGHTLY_EVERY).toEqual({ every: 7, packs: 2 });
    for (const [night, packs] of [[3, 1], [7, 2], [14, 2], [21, 2], [28, 2]]) {
      expect(nightlyMilestone(night), `night ${night}`).toEqual({ night, packs });
    }
    for (const night of [0, 1, 2, 4, 6, 8, 13]) {
      expect(nightlyMilestone(night), `night ${night}`).toBeNull();
    }
  });

  it('always names a later paying night, the wins left to it, and what it pays', () => {
    for (let s = 0; s <= 30; s += 1) {
      const next = nextNightlyMilestone(s);
      expect(next.night, `after ${s}`).toBeGreaterThan(s);
      expect(next.left, `after ${s}`).toBe(next.night - s);
      expect(next.left, `after ${s}`).toBeGreaterThanOrEqual(1);
      expect(nightlyMilestone(next.night)?.packs, `after ${s}`).toBe(next.packs);
      // Nothing pays between here and there, or the line names the wrong night.
      for (let n = s + 1; n < next.night; n += 1) expect(nightlyMilestone(n), `between ${s} and ${next.night}`).toBeNull();
    }
  });

  it('counts the live streak: tonight, last night, and dead after that', () => {
    expect(liveNightlyStreak({ dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: 3 }, TONIGHT)).toBe(3);
    expect(liveNightlyStreak({ dailyKey: TONIGHT, dailyResult: 'loss', dailyStreak: 0 }, TONIGHT)).toBe(0);
    expect(liveNightlyStreak({ dailyKey: YESTERDAY, dailyResult: 'win', dailyStreak: 2 }, TONIGHT)).toBe(2);
    expect(liveNightlyStreak({ dailyKey: TWO_BACK, dailyResult: 'win', dailyStreak: 5 }, TONIGHT)).toBe(0);
    expect(liveNightlyStreak({ dailyKey: YESTERDAY, dailyResult: 'loss', dailyStreak: 0 }, TONIGHT)).toBe(0);
    expect(liveNightlyStreak(null, TONIGHT)).toBe(0);
    expect(liveNightlyStreak({}, TONIGHT)).toBe(0);
  });

  it('agrees with the record a win tonight would write', () => {
    // A live streak is what nextDailyRecord carries on; a dead one restarts at 1.
    for (const record of [
      { dailyKey: YESTERDAY, dailyResult: 'win', dailyStreak: 2 },
      { dailyKey: TWO_BACK, dailyResult: 'win', dailyStreak: 5 },
      { dailyKey: YESTERDAY, dailyResult: 'loss', dailyStreak: 0 },
      {},
    ]) {
      expect(nextDailyRecord(record, true, TONIGHT).dailyStreak).toBe(liveNightlyStreak(record, TONIGHT) + 1);
    }
  });

  it('names the next payout in the briefing', () => {
    expect(nightlyNextLine({ dailyKey: YESTERDAY, dailyResult: 'win', dailyStreak: 2 }, TONIGHT))
      .toBe('Win 3 nights running: a card pack. 1 to go.');
    expect(nightlyNextLine({}, TONIGHT)).toBe('Win 3 nights running: a card pack. 3 to go.');
    expect(nightlyNextLine({ dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: 3 }, TONIGHT))
      .toBe('Win 7 nights running: 2 card packs. 4 to go.');
    expect(nightlyNextLine({ dailyKey: YESTERDAY, dailyResult: 'win', dailyStreak: 8 }, TONIGHT))
      .toBe('Win 14 nights running: 2 card packs. 6 to go.');
    expect(packWords(1)).toBe('a card pack');
    expect(packWords(2)).toBe('2 card packs');
  });

  it('says a paid win, and keeps the plain line when the win paid nothing', () => {
    const won3 = { dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: 3 };
    expect(nightlyReturn(won3, TONIGHT, { paid: { night: 3, packs: 1 } })).toEqual({
      badge: '3 streak',
      line: 'Streak 3. The house sends a card pack.',
    });
    expect(nightlyReturn({ ...won3, dailyStreak: 7 }, TONIGHT, { paid: { night: 7, packs: 2 } }).line)
      .toBe('Streak 7. The house sends 2 card packs.');
    // Reaching 3 without a payout (a streak from before it existed) is not told it was paid.
    expect(nightlyReturn(won3, TONIGHT).line).toBe('Streak 3. The seat is cold until tomorrow.');
  });

  it('sends a lost night back tomorrow with the first payout named, never "Sat"', () => {
    const loss = nightlyReturn({ dailyKey: TONIGHT, dailyResult: 'loss', dailyStreak: 0 }, TONIGHT);
    const first = NIGHTLY_MILESTONES[0];
    expect(loss.badge).toBe('Tomorrow');
    expect(loss.badge).not.toBe('Sat');
    expect(loss.line).toBe(`You sat tonight. Come back tomorrow. Win ${first.night} nights running for ${packWords(first.packs)}.`);
  });

  it('badges an open night with the streak on the line, or Open when it is dead', () => {
    expect(nightlyReturn({ dailyKey: YESTERDAY, dailyResult: 'win', dailyStreak: 2 }, TONIGHT))
      .toEqual({ badge: '2 on the line', line: null });
    expect(nightlyReturn({ dailyKey: TWO_BACK, dailyResult: 'win', dailyStreak: 2 }, TONIGHT))
      .toEqual({ badge: 'Open', line: null });
    expect(nightlyReturn({ dailyKey: YESTERDAY, dailyResult: 'loss', dailyStreak: 0 }, TONIGHT))
      .toEqual({ badge: 'Open', line: null });
  });

  // "N on the line" fits the badge up to 99. A longer run still shows its
  // number in the shorter form, and only an impossible one loses it.
  it('keeps a long streak on the badge within its budget', () => {
    const open = (dailyStreak) => nightlyReturn({ dailyKey: YESTERDAY, dailyResult: 'win', dailyStreak }, TONIGHT).badge;
    expect(open(99)).toBe('99 on the line');
    expect(open(100)).toBe('100 at stake');
    expect(open(99999)).toBe('99999 at stake');
    expect(open(10 ** 6)).toBe('On the line');
  });

  // The House voice: deadpan, no exclamation marks, no shouting (Chuck owns the caps).
  it('fits every line to its slot, in the House voice', () => {
    const house = (text, label) => {
      expect(text, label).not.toMatch(/!/);
      const shouted = text.split(/[^A-Za-z]+/).filter((word) => word.length > 1 && word === word.toUpperCase());
      expect(shouted, label).toEqual([]);
    };
    // Every night of the first two months, and the multi-digit runs past
    // them: the badge's number grows a digit at 100 and 1000.
    const streaks = [...Array.from({ length: 61 }, (_, s) => s), 99, 100, 365, 999, 1000, 3650, 9999];
    for (const s of streaks) {
      const records = [
        ['booked win', { dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: s }],
        ['booked loss', { dailyKey: TONIGHT, dailyResult: 'loss', dailyStreak: s }],
        ['open, live', { dailyKey: YESTERDAY, dailyResult: 'win', dailyStreak: s }],
        ['open, dead', { dailyKey: TWO_BACK, dailyResult: 'win', dailyStreak: s }],
      ];
      for (const [name, record] of records) {
        const label = `${name} at ${s}`;
        const paid = nightlyMilestone(s);
        for (const said of [nightlyReturn(record, TONIGHT), nightlyReturn(record, TONIGHT, { paid })]) {
          expect(said.badge.length, label).toBeLessThanOrEqual(NIGHTLY_BADGE_MAX);
          house(said.badge, label);
          if (said.line !== null) {
            expect(said.line.length, label).toBeLessThanOrEqual(NIGHTLY_LINE_MAX);
            house(said.line, label);
          }
        }
        const next = nightlyNextLine(record, TONIGHT);
        expect(next.length, label).toBeLessThanOrEqual(NIGHTLY_NEXT_MAX);
        house(next, label);
      }
    }
  });
});
