import { describe, it, expect } from 'vitest';
import {
  PACK_REVEAL_NEW, PACK_REVEAL_DUPES, PACK_REVEAL_MAX_CHARS,
  pickIndex, pickRevealLines, freshLine, dupesLine, bonusLine, streakLine,
  OPENS_CAP_TITLE, OPENS_CAP_TITLE_MAX, OPENS_CAP_LINE_MAX,
  opensCapRule, opensCapBack, opensCapSkip, opensCapAfter, opensPaceLine,
  nightlySource, NIGHTLY_SOURCE_TITLE_MAX, NIGHTLY_SOURCE_LINE_MAX,
  DAILY_COMEBACK_LINE,
} from './packLines';
import { BONUS_COINS, BONUS_EVERY, EARNED_OPENS_PER_DAY, STREAK_COINS, bonusForOpen, openAllowed } from './packEconomy';
import { CONVENIENCE, INSTANT_OPEN_GEMS } from './convenience';
import { getTimeUntilReset } from './resetTimer';
import { localDateKey, previousLocalDate, nextNightlyMilestone } from './dailyFight';
import { nextNightlyPack } from './packSources';

// The House voice: deadpan, no exclamation marks, no shouting (Chuck owns the caps).
const house = (text, label) => {
  expect(text, label).not.toMatch(/!/);
  const shouted = text.split(/[^A-Za-z]+/).filter((word) => word.length > 1 && word === word.toUpperCase());
  expect(shouted, label).toEqual([]);
};

describe('pack reveal lines', () => {
  it('every line fits its slot with the largest numbers the slot can show', () => {
    // 10 new cards at most; duplicate coins stay in the low thousands.
    PACK_REVEAL_NEW.forEach((_, i) => expect(freshLine(i, 10).length).toBeLessThanOrEqual(PACK_REVEAL_MAX_CHARS));
    PACK_REVEAL_DUPES.forEach((_, i) => expect(dupesLine(i, 1500).length).toBeLessThanOrEqual(PACK_REVEAL_MAX_CHARS));
  });

  it('leaves no placeholder behind and names no card', () => {
    PACK_REVEAL_NEW.forEach((_, i) => expect(freshLine(i, 3)).not.toMatch(/[{}]/));
    PACK_REVEAL_DUPES.forEach((_, i) => expect(dupesLine(i, 40)).not.toMatch(/[{}]/));
    // The fixed fallback is line 1 of each pool.
    expect(freshLine(0, 4)).toBe('4 new. Don’t make a scene.');
    expect(dupesLine(0, 40)).toBe('+40 coins. Repeat customers.');
  });

  // Coins that were not for a duplicate say what they were for, plainly, and
  // from the table that paid them.
  it("the bonus and the day's first pack say so, inside the same slot", () => {
    expect(bonusLine(BONUS_COINS)).toBe('+72 coins. One pack in 6.');
    expect(bonusForOpen(BONUS_EVERY)).toBe(BONUS_COINS);
    expect(streakLine(STREAK_COINS[1])).toBe('+6 coins. First pack today.');
    for (const line of [bonusLine(BONUS_COINS * 7), streakLine(Math.max(...STREAK_COINS))]) {
      expect(line.length, line).toBeLessThanOrEqual(PACK_REVEAL_MAX_CHARS);
      house(line, line);
    }
  });

  it('never repeats the previous pick when it has a choice', () => {
    for (let last = 0; last < PACK_REVEAL_NEW.length; last++) {
      for (const r of [0, 0.3, 0.99]) {
        expect(pickIndex(PACK_REVEAL_NEW, last, () => r)).not.toBe(last);
      }
    }
    const { fresh, dupes } = pickRevealLines({ fresh: 2, dupes: 1 }, () => 0.2857);
    expect(fresh).toBeLessThan(PACK_REVEAL_NEW.length);
    expect(dupes).toBeLessThan(PACK_REVEAL_DUPES.length);
  });
});

describe("the day's open limit, in words", () => {
  // The widest countdown the clock can print: a day that gains an hour.
  const WIDEST = '24h 59m';

  it('fits every line to the panel with the widest countdown and price', () => {
    expect(OPENS_CAP_TITLE.length).toBeLessThanOrEqual(OPENS_CAP_TITLE_MAX);
    for (const line of [opensCapRule(), opensCapBack(WIDEST), opensCapAfter(WIDEST), opensCapSkip(9999)]) {
      expect(line.length, line).toBeLessThanOrEqual(OPENS_CAP_LINE_MAX);
      house(line, line);
    }
    house(OPENS_CAP_TITLE, 'title');
    expect(opensPaceLine().length).toBeLessThanOrEqual(OPENS_CAP_LINE_MAX);
    house(opensPaceLine(), 'pace');
    // The countdown goes through verbatim, as resetTimer prints it.
    const at = new Date(2026, 11, 8, 21, 0);
    expect(getTimeUntilReset(false, at)).toBe('3h 0m');
    expect(opensCapBack(getTimeUntilReset(false, at))).toBe('More at midnight, in 3h 0m. Your packs keep.');
  });

  it("names the limit from the table the store counts, and no other number", () => {
    const rule = opensCapRule();
    expect(rule.match(/\d+/g)).toEqual([String(EARNED_OPENS_PER_DAY)]);
    // The store refuses the open past that count, and allows the one before.
    const today = new Date().toDateString();
    expect(openAllowed({ earnedOpensToday: EARNED_OPENS_PER_DAY, earnedOpensDay: today, today })).toBe(false);
    expect(openAllowed({ earnedOpensToday: EARNED_OPENS_PER_DAY - 1, earnedOpensDay: today, today })).toBe(true);
    // The rule, the wait and the last-open line sell nothing.
    for (const line of [rule, opensCapBack('3h 0m'), opensCapAfter('3h 0m')]) {
      expect(line).not.toMatch(/gem|instant|buy|skip|\$|price/i);
    }
  });

  it('says only what the Shop actually sells about the shortcut', () => {
    const instant = CONVENIENCE.find((c) => c.id === 'instant_open');
    expect(instant.name).toBe('Instant open');
    expect(instant.gems).toBe(INSTANT_OPEN_GEMS);
    const line = opensCapSkip(INSTANT_OPEN_GEMS);
    expect(line).toContain(instant.name);
    expect(line).toContain(`${INSTANT_OPEN_GEMS} gems`);
    // "Lifts the limit" is true: the store lets an Instant open past it.
    const today = new Date().toDateString();
    expect(openAllowed({ earnedOpensToday: EARNED_OPENS_PER_DAY * 3, earnedOpensDay: today, today, instant: true })).toBe(true);
    expect(instant.blurb).toMatch(/daily open cap/);
  });
});

describe("the empty table's Nightly row, in words", () => {
  const TONIGHT = localDateKey(new Date(2026, 11, 8, 21, 0));
  const YESTERDAY = previousLocalDate(TONIGHT);
  const TWO_BACK = previousLocalDate(YESTERDAY);

  it('fits every streak and record to the row, says tonight only while the seat is open, and names the table', () => {
    const streaks = [...Array.from({ length: 61 }, (_, s) => s), 99, 100, 999, 9999];
    for (const s of streaks) {
      const records = [
        ['open, live', { dailyKey: YESTERDAY, dailyResult: 'win', dailyStreak: s }],
        ['open, dead', { dailyKey: TWO_BACK, dailyResult: 'win', dailyStreak: s }],
        ['booked win', { dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: s }],
        ['booked loss', { dailyKey: TONIGHT, dailyResult: 'loss', dailyStreak: 0 }],
      ];
      for (const [label, record] of records) {
        const next = nextNightlyPack(record, TONIGHT);
        const words = nightlySource(next);
        const tag = `${label} ${s}`;
        expect(words.title.length, tag).toBeLessThanOrEqual(NIGHTLY_SOURCE_TITLE_MAX);
        expect(words.detail.length, tag).toBeLessThanOrEqual(NIGHTLY_SOURCE_LINE_MAX);
        house(words.title, tag);
        house(words.detail, tag);
        expect(words.title, tag).toContain(`streak of ${next.night} `);
        expect(words.title, tag).toContain(`${next.packs} pack`);
        if (next.left > 1) expect(words.detail, tag).toContain(String(next.left));
        expect(words.detail.includes('tonight'), tag).toBe(next.open);
        expect(words.detail.includes('tomorrow'), tag).toBe(!next.open);
      }
    }
  });

  it('reads a fresh save as the first paying night of the table', () => {
    const first = nextNightlyMilestone(0);
    expect(nightlySource(nextNightlyPack({}, TONIGHT))).toEqual({
      title: `Nightly streak of ${first.night} · ${first.packs} pack${first.packs === 1 ? '' : 's'}`,
      detail: `Win ${first.night} nights running, starting tonight.`,
    });
  });
});

// The login row's word for a claim whose packs include the comeback tab's
// (packSources.nextDailyPack's `comeback`). The same slot as the Nightly row's.
describe('the empty table’s comeback line', () => {
  it('says today, and why, in the House’s voice and the row’s budget', () => {
    expect(DAILY_COMEBACK_LINE).toMatch(/^Today/);
    expect(DAILY_COMEBACK_LINE.length).toBeLessThanOrEqual(NIGHTLY_SOURCE_LINE_MAX);
    house(DAILY_COMEBACK_LINE, 'comeback');
  });
});
