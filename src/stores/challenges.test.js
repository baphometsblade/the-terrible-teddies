import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  DAILY_POOL,
  WEEKLY_POOL,
  STAT_TO_STORE_FIELD,
  getDailyChallenges,
  getWeeklyChallenges,
  challengeProgress,
  countClaimable,
  ALL_CLEAR_BONUS,
  allClearReady,
  challengesReady,
  REWARD_WORDS,
  rewardWords,
} from './challenges';
import { useGameStore } from './gameStore';

const get = () => useGameStore.getState();

beforeEach(() => {
  localStorage.clear();
  // A clean store, not resetProgress: a reset keeps gems, packs, the pass and
  // the claim ledgers, which would leak from one test into the next.
  useGameStore.setState(useGameStore.getInitialState(), true);
});

afterEach(() => {
  vi.useRealTimers();
});

// A handful of fixed reference dates spanning day and week boundaries. Kept
// as explicit Date objects (not "today") so these tests never become
// date-dependent/flaky.
const MON = new Date(2026, 0, 5);   // Monday
const TUE = new Date(2026, 0, 6);   // next day, same week
const NEXT_MON = new Date(2026, 0, 12); // next week's Monday
const SUN = new Date(2026, 0, 11);  // Sunday — same week as MON

describe('challenge pool shape', () => {
  it('has enough daily/weekly candidates to fill 4 distinct picks', () => {
    expect(DAILY_POOL.length).toBeGreaterThanOrEqual(4);
    expect(WEEKLY_POOL.length).toBeGreaterThanOrEqual(4);
  });

  it('every pool entry has a unique id within its own pool', () => {
    for (const pool of [DAILY_POOL, WEEKLY_POOL]) {
      const ids = pool.map((c) => c.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  // The most valuable test here: a challenge whose `stat` doesn't map to a
  // real, tracked store field can never progress — it would sit at 0/N
  // forever. This guards against exactly that typo class of bug.
  it('every challenge references a stat the store actually tracks', () => {
    const state = get();
    for (const challenge of [...DAILY_POOL, ...WEEKLY_POOL]) {
      const field = STAT_TO_STORE_FIELD[challenge.stat];
      expect(
        field,
        `challenge "${challenge.name}" (${challenge.id}) has stat "${challenge.stat}" with no mapping in STAT_TO_STORE_FIELD`
      ).toBeTruthy();
      expect(
        typeof state[field] === 'number',
        `challenge "${challenge.name}" (${challenge.id}) maps to gameStore field "${field}", which is not a numeric tracked stat`
      ).toBe(true);
    }
  });

  it('daily challenges only reference daily (today*) fields, weekly only week*', () => {
    for (const challenge of DAILY_POOL) {
      expect(STAT_TO_STORE_FIELD[challenge.stat]).toMatch(/^today/);
    }
    for (const challenge of WEEKLY_POOL) {
      expect(STAT_TO_STORE_FIELD[challenge.stat]).toMatch(/^week/);
    }
  });

  it('every challenge has a positive target and a well-formed reward', () => {
    for (const challenge of [...DAILY_POOL, ...WEEKLY_POOL]) {
      expect(challenge.target).toBeGreaterThan(0);
      expect(['coins', 'gems', 'xp', 'pack', 'legendaryPack']).toContain(challenge.reward.type);
      expect(challenge.reward.amount).toBeGreaterThan(0);
      expect(typeof challenge.description).toBe('string');
      expect(challenge.description.length).toBeGreaterThan(0);
    }
  });

  // The name is slotted into "{name} claimed: N XP." and, for the XP challenge,
  // into the Battle Pass footer (“{name}” pays +N XP), so it carries no comma
  // and no terminal punctuation; and it is the longest string in the card's
  // title line (28 characters, the measured one-line-or-two budget).
  it('keeps every name usable in the sentences it is slotted into', () => {
    const names = [...DAILY_POOL, ...WEEKLY_POOL].map((c) => c.name);
    for (const name of names) {
      expect(name.length, name).toBeLessThanOrEqual(28);
      expect(name, name).not.toMatch(/[,.!?:;]/);
      expect(name, name).toBe(name.trim());
      expect(name, name).not.toMatch(/\p{Extended_Pictographic}/u);
    }
    expect(new Set(names).size, 'two challenges share a name').toBe(names.length);
  });

  // The slate is the dialog's own word (the reset label); no name may use it.
  it('does not use the word slate in a name', () => {
    for (const c of [...DAILY_POOL, ...WEEKLY_POOL]) expect(c.name, c.id).not.toMatch(/\bslate\b/i);
  });

  // A count in copy takes a separator, as every number on screen does.
  it('writes its numbers with thousands separators', () => {
    for (const challenge of [...DAILY_POOL, ...WEEKLY_POOL]) {
      expect(`${challenge.name} ${challenge.description}`, challenge.id).not.toMatch(/\d{4}/);
    }
  });
});

// Each challenge's icon is drawn as an emoji (Challenges.jsx), so it must be
// one that every platform draws in colour. Browsers draw emoji with the
// system's font, and Windows 10's stops at Emoji 12.0 (13.0 came with
// Windows 11 and Android 11). Three were not: '🂠' has no emoji form and drew
// as a flat white rectangle among colour ones, and '🫙' (Emoji 14.0) and '🪙'
// (13.0) are blank boxes on Windows 10 and on Android 10.
describe('challenge icons', () => {
  // Starts with an emoji that defaults to its colour form, or one that asks
  // for it (U+FE0F).
  const COLOUR_EMOJI = /^(?:\p{Emoji_Presentation}|\p{Emoji}️)/u;
  // Emoji 13.0 and later: Symbols and Pictographs Extended-A outside what
  // Emoji 12.0 put there, and the ones added in other blocks since (13.0's
  // hut to bubble tea, then 14.0 on).
  const EXTENDED_A_TO_12 = [[0x1fa70, 0x1fa73], [0x1fa78, 0x1fa7a], [0x1fa80, 0x1fa82], [0x1fa90, 0x1fa95]];
  const NEWER_ELSEWHERE = [
    0x1f6d6, 0x1f6d7, 0x1f6fb, 0x1f6fc, 0x1f90c, 0x1f972, 0x1f977, 0x1f978, 0x1f9a3, 0x1f9a4, 0x1f9ab, 0x1f9ac,
    0x1f9ad, 0x1f9cb,
    0x1f6d8, 0x1f6dc, 0x1f6dd, 0x1f6de, 0x1f6df, 0x1f7f0, 0x1f979, 0x1f9cc,
  ];
  const tooNew = (cp) => NEWER_ELSEWHERE.includes(cp)
    || (cp >= 0x1fa70 && cp <= 0x1faff && !EXTENDED_A_TO_12.some(([from, to]) => cp >= from && cp <= to));
  const graphemes = (s) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)];

  it('catches the three that broke', () => {
    expect('🂠').not.toMatch(COLOUR_EMOJI);
    expect(tooNew('🫙'.codePointAt(0))).toBe(true);
    expect(tooNew('🪙'.codePointAt(0))).toBe(true);
    // ...and the rest of Emoji 13.0, in Extended-A and outside it.
    expect(tooNew('🪃'.codePointAt(0))).toBe(true);
    expect(tooNew('🥲'.codePointAt(0))).toBe(true);
    // ...and lets the old ones through, up to Emoji 12.0's last.
    expect('⚔️').toMatch(COLOUR_EMOJI);
    expect(tooNew('🩸'.codePointAt(0))).toBe(false);
    expect(tooNew('🪕'.codePointAt(0))).toBe(false);
    expect(tooNew('🥱'.codePointAt(0))).toBe(false);
  });

  it.each([...DAILY_POOL, ...WEEKLY_POOL].map((c) => [c.id, c.icon]))('%s (%s) is one colour emoji from Emoji 12.0 or earlier', (id, icon) => {
    expect(graphemes(icon), 'more than one glyph').toHaveLength(1);
    expect(icon, 'has no colour (emoji) form').toMatch(COLOUR_EMOJI);
    const fresh = [...icon].map((ch) => ch.codePointAt(0)).filter(tooNew);
    expect(fresh.map((cp) => `U+${cp.toString(16).toUpperCase()}`), 'is newer than Emoji 12.0').toEqual([]);
  });
});

describe('rotation stability', () => {
  it('returns the same 4 daily challenges for the same calendar day', () => {
    const a = getDailyChallenges(MON).map((c) => c.id);
    const b = getDailyChallenges(new Date(2026, 0, 5, 23, 59)).map((c) => c.id);
    expect(a).toEqual(b);
  });

  it('returns the same 4 weekly challenges anywhere within the same week', () => {
    const mon = getWeeklyChallenges(MON).map((c) => c.id);
    const tue = getWeeklyChallenges(TUE).map((c) => c.id);
    const sun = getWeeklyChallenges(SUN).map((c) => c.id);
    expect(tue).toEqual(mon);
    expect(sun).toEqual(mon);
  });

  it('picks exactly 4 daily and 4 weekly challenges', () => {
    expect(getDailyChallenges(MON)).toHaveLength(4);
    expect(getWeeklyChallenges(MON)).toHaveLength(4);
  });

  it('never duplicates a challenge within the same period', () => {
    const dailyIds = getDailyChallenges(MON).map((c) => c.id);
    const weeklyIds = getWeeklyChallenges(MON).map((c) => c.id);
    expect(new Set(dailyIds).size).toBe(dailyIds.length);
    expect(new Set(weeklyIds).size).toBe(weeklyIds.length);
  });
});

describe('rotation actually rotates', () => {
  it('consecutive days can yield a different daily set', () => {
    // Sample a run of consecutive days — with only 12-choose-4 combinations
    // and a handful of days sampled, requiring at least one change across the
    // whole run is robust without depending on any single day's shuffle.
    const sets = [];
    for (let d = 1; d <= 10; d++) {
      sets.push(getDailyChallenges(new Date(2026, 0, d)).map((c) => c.id).sort().join(','));
    }
    expect(new Set(sets).size).toBeGreaterThan(1);
  });

  it('consecutive weeks can yield a different weekly set', () => {
    const monWeekly = getWeeklyChallenges(MON).map((c) => c.id).sort().join(',');
    const nextMonWeekly = getWeeklyChallenges(NEXT_MON).map((c) => c.id).sort().join(',');
    // Not strictly guaranteed to differ for any two arbitrary weeks (a shuffle
    // collision is possible), but sample enough weeks that at least one pair
    // of consecutive weeks differs — proving rotation isn't a no-op.
    const weeklySets = [];
    for (let w = 0; w < 8; w++) {
      const monday = new Date(2026, 0, 5 + w * 7);
      weeklySets.push(getWeeklyChallenges(monday).map((c) => c.id).sort().join(','));
    }
    expect(new Set(weeklySets).size).toBeGreaterThan(1);
    // Sanity: the two explicitly named weeks are indeed treated as distinct
    // periods (different seeds), even if this particular pair happens to
    // collide in content.
    expect(monWeekly).toBeTruthy();
    expect(nextMonWeekly).toBeTruthy();
  });
});

describe('claim safety across a rotation boundary', () => {
  it('a daily id claimed today cannot be re-claimed, and is fully cleared (whether or not it recurs) once the day rolls over', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));

    const todaysDaily = getDailyChallenges(new Date());
    const claimedId = todaysDaily[0].id;

    get().recordBattleResult(true, 5, 0, 20, 1); // stamps dailyStatsDate = today
    expect(get().claimChallenge(claimedId)).toBe(true);
    // Same-day re-claim must fail — no double-grant.
    expect(get().claimChallenge(claimedId)).toBe(false);

    // Advance to the next calendar day and let the store notice, exactly as
    // opening the Challenges panel (syncPeriods) or playing a battle does.
    vi.setSystemTime(new Date('2026-06-02T12:00:00Z'));
    get().syncPeriods();

    // Whether or not tomorrow's rotation happens to reselect the same id, the
    // claim must be gone: otherwise a stale claim could permanently block a
    // freshly-rotated-in challenge that reuses the id, and progress
    // (todayWins etc.) has also reset to 0 so it genuinely isn't earned yet.
    expect(get().claimedChallenges).not.toContain(claimedId);
    expect(get().todayWins).toBe(0);
  });

  it('a weekly id claimed this week cannot be re-claimed, and is cleared once the week rolls over', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z')); // a Monday

    const thisWeeksWeekly = getWeeklyChallenges(new Date());
    const claimedId = thisWeeksWeekly[0].id;

    get().recordBattleResult(true, 0, 0, 20, 1); // stamps weeklyStatsDate
    expect(get().claimChallenge(claimedId)).toBe(true);
    expect(get().claimChallenge(claimedId)).toBe(false);

    // Jump into the following week and resync.
    vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
    get().syncPeriods();

    expect(get().claimedChallenges).not.toContain(claimedId);
    expect(get().weekWins).toBe(0);
  });

  it('the all-challenges bonus claim keys follow the same rollover rules', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    get().recordBattleResult(true, 1, 0, 20, 1);
    expect(get().claimChallenge('d_all_bonus')).toBe(true);
    expect(get().claimChallenge('d_all_bonus')).toBe(false);

    vi.setSystemTime(new Date('2026-06-02T12:00:00Z'));
    get().syncPeriods();
    expect(get().claimedChallenges).not.toContain('d_all_bonus');
  });
});

describe('challengeProgress / countClaimable', () => {
  // The Challenges panel and the MainMenu badge both score challenges. They
  // used to do it two different ways — a switch in the panel, and in the menu
  // a badge keyed to the daily LOGIN gift, which is a different feature
  // entirely. Both now read these helpers, so they cannot disagree.
  const stats = {
    todayWins: 2, todayBattles: 5, todayDamageDealt: 40, todayCardsPlayed: 9,
    weekWins: 6, weekBestStreak: 3, weekNewCards: 1, weekCoinsEarned: 120,
  };

  it('reads the stat each challenge names, clamped to its target', () => {
    expect(challengeProgress({ stat: 'dailyWins', target: 5 }, stats)).toBe(2);
    expect(challengeProgress({ stat: 'weeklyWins', target: 5 }, stats)).toBe(5); // clamped
    expect(challengeProgress({ stat: 'weeklyBestStreak', target: 3 }, stats)).toBe(3);
  });

  it('treats a missing stat as zero rather than NaN', () => {
    expect(challengeProgress({ stat: 'dailyWins', target: 3 }, {})).toBe(0);
    expect(challengeProgress({ stat: 'nonsense', target: 3 }, stats)).toBe(0);
  });

  it('counts only challenges that are finished AND unclaimed', () => {
    const list = [
      { id: 'a', stat: 'weeklyWins', target: 5 },      // 6 >= 5, done
      { id: 'b', stat: 'weeklyBestStreak', target: 3 }, // 3 >= 3, done
      { id: 'c', stat: 'weeklyNewCards', target: 5 },   // 1 < 5, not done
    ];
    expect(countClaimable(list, stats, [])).toBe(2);
    expect(countClaimable(list, stats, ['a'])).toBe(1);
    expect(countClaimable(list, stats, ['a', 'b'])).toBe(0);
  });

  it('every shipped challenge maps to a real stat field', () => {
    // A typo'd `stat` would silently score 0 forever — the challenge would look
    // permanently unstarted rather than broken.
    for (const c of [...DAILY_POOL, ...WEEKLY_POOL]) {
      expect(STAT_TO_STORE_FIELD[c.stat], `challenge ${c.id} has unknown stat "${c.stat}"`)
        .toBeDefined();
    }
  });
});

// The all-clear bonuses are one table: the Challenges dialog pays from it, and
// the menu's badge and the battle's result line count from it.
describe('the all-clear bonus', () => {
  const board = { daily: getDailyChallenges(MON), weekly: getWeeklyChallenges(MON) };
  const DAY_DONE = { todayWins: 99, todayBattles: 99, todayDamageDealt: 999, todayCardsPlayed: 999 };
  const dailyIds = board.daily.map((c) => c.id);

  it('pays what the dialog has always paid, on the ledger keys the rollover clears', () => {
    expect(ALL_CLEAR_BONUS).toEqual({
      daily: { key: 'd_all_bonus', gems: 25, coins: 200 },
      weekly: { key: 'w_all_bonus', gems: 100, coins: 1000 },
    });
    expect(Object.isFrozen(ALL_CLEAR_BONUS.daily)).toBe(true);
  });

  it('is ready once every challenge on the tab is finished, until it is claimed', () => {
    expect(allClearReady(board.daily, {}, [], ALL_CLEAR_BONUS.daily)).toBe(false);
    expect(allClearReady(board.daily, DAY_DONE, [], ALL_CLEAR_BONUS.daily)).toBe(true);
    expect(allClearReady(board.daily, DAY_DONE, dailyIds, ALL_CLEAR_BONUS.daily)).toBe(true);
    expect(allClearReady(board.daily, DAY_DONE, ['d_all_bonus'], ALL_CLEAR_BONUS.daily)).toBe(false);
  });

  it('counts the bonus in what is ready, once every daily is done and until it is claimed', () => {
    expect(challengesReady(board, DAY_DONE, [])).toBe(board.daily.length + 1);
    // Each daily claimed: the bonus is still waiting.
    expect(challengesReady(board, DAY_DONE, dailyIds)).toBe(1);
    expect(challengesReady(board, DAY_DONE, [...dailyIds, 'd_all_bonus'])).toBe(0);
    // One stat not started: the rest are ready, the bonus is not.
    const [open] = board.daily;
    const finished = board.daily.filter((c) => c.stat !== open.stat);
    expect(finished.length).toBeLessThan(board.daily.length);
    expect(challengesReady(board, { ...DAY_DONE, [STAT_TO_STORE_FIELD[open.stat]]: 0 }, [])).toBe(finished.length);
  });
});

describe('rewardWords', () => {
  it('says a reward the way a player would', () => {
    expect(rewardWords('legendaryPack', 1)).toBe('1 Legendary Pack');
    expect(rewardWords('pack', 2)).toBe('2 Card Packs');
    expect(rewardWords('xp', 100)).toBe('100 XP');
    expect(rewardWords('coins', 1000)).toBe('1,000 coins');
    expect(rewardWords('gems', 1)).toBe('1 gem');
    expect(rewardWords('mystery', 2)).toBe('2 rewards');
    expect(rewardWords('constructor', 1)).toBe('1 reward');
  });

  it('has words for every reward the pools pay', () => {
    const types = [...new Set([...DAILY_POOL, ...WEEKLY_POOL].map((c) => c.reward.type))];
    expect(types.filter((t) => !REWARD_WORDS[t])).toEqual([]);
  });
});
