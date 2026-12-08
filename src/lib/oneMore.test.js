import { describe, it, expect } from 'vitest';
import { oneMoreFor, NEAR_LEFT } from './oneMore';
import { ONE_MORE } from './oneMoreLines';
import { battleCoins } from './battleCoins';
import { rerollPatch, visibleChallenges } from './questReroll';
import {
  DAILY_POOL, WEEKLY_POOL, ALL_CLEAR_BONUS, STAT_TO_STORE_FIELD,
  getDailyChallenges, getWeeklyChallenges, rewardWords, weekKeyOf,
} from '@/stores/challenges';

// Every expectation is built from the pools and tables, and every date is
// pinned through `now` (a day picked for the quests its rotation shows), so
// nothing here depends on today.

const DAYS = [...Array(400).keys()].map((i) => new Date(2027, 0, 1 + i, 12));
const dayWhere = (test) => {
  const day = DAYS.find((d) => test(getDailyChallenges(d), getWeeklyChallenges(d)));
  expect(day, 'no day in range fits').toBeTruthy();
  return day;
};
const byId = (id) => [...DAILY_POOL, ...WEEKLY_POOL].find((c) => c.id === id);
const field = (c) => STAT_TO_STORE_FIELD[c.stat];
const rewardOf = (c) => rewardWords(c.reward.type, c.reward.amount);

// Every challenge and both bonuses claimed, except the ones named.
const EVERY_CLAIM = [
  ...DAILY_POOL.map((c) => c.id), ...WEEKLY_POOL.map((c) => c.id),
  ALL_CLEAR_BONUS.daily.key, ALL_CLEAR_BONUS.weekly.key,
];
const claimedBut = (...ids) => EVERY_CLAIM.filter((id) => !ids.includes(id));
// Every quest on a tab finished (progress is clamped to the target).
const DAY_DONE = { todayWins: 99, todayBattles: 99, todayDamageDealt: 999, todayCardsPlayed: 999 };
const WEEK_DONE = { weekWins: 99, weekBestStreak: 99, weekNewCards: 99, weekCoinsEarned: 99999, weekPvpWins: 99 };
const NONE_DONE = {
  todayWins: 0, todayBattles: 0, todayDamageDealt: 0, todayCardsPlayed: 0,
  weekWins: 0, weekBestStreak: 0, weekNewCards: 0, weekCoinsEarned: 0, weekPvpWins: 0,
};

const isNear = (c) => ['dailyWins', 'dailyGames'].includes(c.stat);
const isAmount = (c) => ['dailyDamage', 'dailyCardsPlayed'].includes(c.stat);

describe('oneMoreFor', () => {
  // One day, five states: each takes away what won the one before.
  it('names the nearest thing in order: near, amount, bonus, claim, streak', () => {
    const now = dayWhere((daily) => daily.some(isNear) && daily.some(isAmount));
    const daily = getDailyChallenges(now);
    const near = daily.find(isNear);
    const amount = daily.find(isAmount);
    const weekly = getWeeklyChallenges(now)[0];
    const nearLine = ONE_MORE.near({
      left: 1, unit: near.stat === 'dailyGames' ? 'fight' : 'win', name: near.name, reward: rewardOf(near),
    });

    // A near quest beats an open amount quest and a weekly reward to claim.
    const base = { ...NONE_DONE, ...WEEK_DONE, [field(near)]: near.target - 1 };
    expect(oneMoreFor({ ...base, claimedChallenges: claimedBut(near.id, amount.id, weekly.id) }, { won: true, now }))
      .toEqual({ id: 'near', line: nearLine });

    // Then the amount quest, over the weekly reward.
    const amountLine = ONE_MORE[amount.stat === 'dailyDamage' ? 'damage' : 'cards']({
      left: amount.target, name: amount.name, reward: rewardOf(amount),
    });
    expect(oneMoreFor({ ...base, claimedChallenges: claimedBut(amount.id, weekly.id) }, { won: true, now }))
      .toEqual({ id: 'amount', line: amountLine });

    // A finished tab with its bonus waiting beats the weekly reward.
    const done = { ...base, ...DAY_DONE };
    const bonus = ALL_CLEAR_BONUS.daily;
    expect(oneMoreFor({ ...done, claimedChallenges: claimedBut(bonus.key, weekly.id) }, { won: true, now })).toEqual({
      id: 'bonus',
      line: ONE_MORE.bonus({ period: 'daily', gems: rewardWords('gems', bonus.gems), coins: rewardWords('coins', bonus.coins) }),
    });

    // With the bonus claimed, the rewards still waiting are counted.
    expect(oneMoreFor({ ...done, claimedChallenges: claimedBut(near.id, weekly.id), currentWinStreak: 3 }, { won: true, now }))
      .toEqual({ id: 'claim', line: ONE_MORE.claim({ n: 2 }) });

    // Everything claimed: a running streak says what the next win pays.
    expect(oneMoreFor({ ...done, claimedChallenges: EVERY_CLAIM, currentWinStreak: 3 }, { won: true, now }))
      .toEqual({ id: 'streak', line: ONE_MORE.streak({ win: battleCoins(true, 4), loss: battleCoins(false, 0) }) });

    // And nothing at all after a loss with everything claimed.
    expect(oneMoreFor({ ...done, claimedChallenges: EVERY_CLAIM, currentWinStreak: 0 }, { won: false, now })).toBeNull();
  });

  it('names the quest with the fewest left, and only within NEAR_LEFT', () => {
    // The longest fights quest, so it can be further away than NEAR_LEFT.
    const long = [...DAILY_POOL].filter((c) => c.stat === 'dailyGames').sort((a, b) => b.target - a.target)[0];
    expect(long.target).toBeGreaterThan(NEAR_LEFT);
    const now = dayWhere((daily) => daily.includes(long));
    const state = (todayBattles) => ({ ...NONE_DONE, todayBattles, claimedChallenges: claimedBut(long.id) });
    expect(oneMoreFor(state(long.target - NEAR_LEFT), { now })?.line)
      .toBe(ONE_MORE.near({ left: NEAR_LEFT, unit: 'fight', name: long.name, reward: rewardOf(long) }));
    expect(oneMoreFor(state(long.target - NEAR_LEFT - 1), { now })).toBeNull();

    // Two win quests, both within NEAR_LEFT, on a day the one with fewer left
    // comes second on the board: naming the first one in reach would fail.
    // Enough wins that the first is NEAR_LEFT away and the second is not done.
    const winsOn = (daily) => daily.filter((c) => c.stat === 'dailyWins');
    const both = dayWhere((daily) => {
      const [a, b] = winsOn(daily);
      return Boolean(b) && a.target > b.target && a.target >= NEAR_LEFT && a.target - NEAR_LEFT < b.target;
    });
    const [first, closest] = winsOn(getDailyChallenges(both));
    const todayWins = first.target - NEAR_LEFT;
    const said = oneMoreFor({ ...NONE_DONE, todayWins, claimedChallenges: claimedBut(first.id, closest.id) }, { now: both });
    expect(said).toEqual({
      id: 'near',
      line: ONE_MORE.near({ left: closest.target - todayWins, unit: 'win', name: closest.name, reward: rewardOf(closest) }),
    });
  });

  it('never names a quest the reroll swapped out', () => {
    const now = dayWhere((daily) => daily.some((c) => c.id === 'd4'));
    const d4 = byId('d4');
    const state = { ...NONE_DONE, todayBattles: d4.target - 1, claimedChallenges: claimedBut('d4') };
    expect(oneMoreFor(state, { now })?.line).toContain(d4.name);

    const questRerolls = rerollPatch(state, 'daily', 'd4', now);
    expect(questRerolls, 'd4 can be rerolled').not.toBeNull();
    const swapped = { ...state, questRerolls };
    const replacement = visibleChallenges(swapped, now).daily.find((c) => !getDailyChallenges(now).includes(c));
    expect(oneMoreFor(swapped, { now })?.line ?? '').not.toContain(d4.name);
    // Even with the replacement open too, the one gone stays gone.
    const open = { ...swapped, claimedChallenges: claimedBut('d4', replacement.id) };
    expect(oneMoreFor(open, { now })?.line ?? '').not.toContain(d4.name);
  });

  // recordBattleResult stamps the counters from its own clock, and GameBoard
  // reads a second one a moment later to pick the board. A fight booked just
  // before midnight leaves yesterday's counters beside today's board.
  it('says nothing when the counters are stamped for another day or week', () => {
    const now = dayWhere((daily) => daily.some((c) => c.id === 'd4'));
    const d4 = byId('d4');
    const state = { ...NONE_DONE, todayBattles: d4.target - 1, claimedChallenges: claimedBut('d4') };
    const thisWeek = weekKeyOf(now);
    expect(oneMoreFor({ ...state, dailyStatsDate: now.toDateString(), weeklyStatsDate: thisWeek }, { now })?.line)
      .toContain(d4.name);

    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 10);
    const booked = new Date(midnight.getTime() - 20);
    expect(booked.toDateString()).not.toBe(midnight.toDateString());
    expect(oneMoreFor({ ...state, dailyStatsDate: booked.toDateString(), weeklyStatsDate: weekKeyOf(booked) }, { now: midnight }))
      .toBeNull();
    // The week's stamp alone is checked too.
    const lastWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7, 12);
    expect(oneMoreFor({ ...state, dailyStatsDate: now.toDateString(), weeklyStatsDate: weekKeyOf(lastWeek) }, { now }))
      .toBeNull();
  });

  it('never names a claimed quest, or a finished one', () => {
    const now = dayWhere((daily) => daily.some((c) => c.id === 'd4'));
    const d4 = byId('d4');
    // Claimed, one fight from done.
    expect(oneMoreFor({ ...NONE_DONE, todayBattles: d4.target - 1, claimedChallenges: EVERY_CLAIM }, { now })).toBeNull();
    // Finished and not claimed: there is a reward to claim, not a fight to go.
    expect(oneMoreFor({ ...NONE_DONE, todayBattles: d4.target, claimedChallenges: claimedBut('d4') }, { now }))
      .toEqual({ id: 'claim', line: ONE_MORE.claim({ n: 1 }) });
  });

  // A fight does not move these by one, or at all: a streak, a new card, a
  // live brawl, coins. None is ever "one fight" away. Every weekly quest but
  // the wins, from the pool, so one added later is held to it too.
  const NEVER_NEAR = WEEKLY_POOL.filter((c) => c.stat !== 'weeklyWins').map((c) => c.id);
  it.each(NEVER_NEAR)('never names weekly quest %s', (id) => {
    const quest = byId(id);
    const now = dayWhere((_, weekly) => weekly.some((c) => c.id === id));
    const state = { ...NONE_DONE, [field(quest)]: quest.target - 1, claimedChallenges: claimedBut(id) };
    expect(oneMoreFor(state, { won: false, now })).toBeNull();
  });

  it('phrases a damage quest as an amount to go, even one point short', () => {
    const now = dayWhere((daily) => daily.some((c) => c.stat === 'dailyDamage'));
    const quest = getDailyChallenges(now).find((c) => c.stat === 'dailyDamage');
    for (const left of [1, 2, NEAR_LEFT, quest.target]) {
      const said = oneMoreFor({
        ...NONE_DONE, todayDamageDealt: quest.target - left, claimedChallenges: claimedBut(quest.id),
      }, { now });
      expect(said).toEqual({ id: 'amount', line: ONE_MORE.damage({ left, name: quest.name, reward: rewardOf(quest) }) });
      expect(said.line).not.toMatch(/fight/);
    }
  });

  it('names the amount quest with the smallest share left', () => {
    const now = dayWhere((daily) => daily.filter(isAmount).length >= 2);
    const [a, b] = getDailyChallenges(now).filter(isAmount);
    // a nearly done, b untouched; then the other way about.
    const state = (aDone, bDone) => ({
      ...NONE_DONE,
      claimedChallenges: claimedBut(a.id, b.id),
      ...(field(a) === field(b)
        ? { [field(a)]: aDone ? a.target - 1 : 0 }
        : { [field(a)]: aDone ? a.target - 1 : 0, [field(b)]: bDone ? b.target - 1 : 0 }),
    });
    expect(oneMoreFor(state(true, false), { now }).line).toContain(a.name);
    if (field(a) !== field(b)) expect(oneMoreFor(state(false, true), { now }).line).toContain(b.name);
  });

  it('quotes the streak from battleCoins, and only when nothing would scale it', () => {
    const now = DAYS[0];
    const quiet = { ...NONE_DONE, claimedChallenges: EVERY_CLAIM };
    for (const streak of [1, 2, 7]) {
      expect(oneMoreFor({ ...quiet, currentWinStreak: streak }, { won: true, now })).toEqual({
        id: 'streak',
        line: `Next win pays ${battleCoins(true, streak + 1)} coins. A loss pays ${battleCoins(false, 0)} and ends the run.`,
      });
    }
    const running = { ...quiet, currentWinStreak: 2 };
    expect(oneMoreFor({ ...running, coinDoublerExpiresAt: now.getTime() + 60_000 }, { won: true, now })).toBeNull();
    expect(oneMoreFor({ ...running, eventArmed: 'happy-hour' }, { won: true, now })).toBeNull();
    // A doubler that has run out does not count.
    expect(oneMoreFor({ ...running, coinDoublerExpiresAt: now.getTime() - 1 }, { won: true, now })?.id).toBe('streak');
    // No streak line after a loss, or before a streak has started.
    expect(oneMoreFor(running, { won: false, now })).toBeNull();
    expect(oneMoreFor({ ...quiet, currentWinStreak: 0 }, { won: true, now })).toBeNull();
  });

  it('is null when everything is claimed and there is no streak', () => {
    for (const now of DAYS.slice(0, 14)) {
      expect(oneMoreFor({ ...NONE_DONE, claimedChallenges: EVERY_CLAIM }, { won: true, now })).toBeNull();
      expect(oneMoreFor({ ...DAY_DONE, ...WEEK_DONE, claimedChallenges: EVERY_CLAIM }, { won: false, now })).toBeNull();
    }
  });
});
