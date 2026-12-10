// Where gems come from without a card: the routes the closed gem shop offers
// instead of a dead end. Every number is read off the tables that pay it
// (the challenge rotation, the login streak, the Battle Pass's free track),
// so retuning a reward retunes the line with it. No store import: the Shop
// passes the state (claims and quest rerolls) and the login table in, as
// battlePass.js expects.

import { visibleChallenges } from './questReroll.js';
import { BATTLE_PASS_REWARDS, passOf } from './battlePass.js';

const gemsOf = (reward) => (reward?.type === 'gems' && Number.isFinite(reward.amount) ? reward.amount : 0);

/**
 * Gems on this rotation's daily and weekly challenges that are not claimed
 * yet, finished or not. The boards are the ones the player sees, rerolls
 * applied (`state.questRerolls`), as Challenges draws them. The all-done
 * bonuses are left out: this is a floor, never a promise.
 */
export function challengeGemsLeft(state = {}, date = new Date()) {
  const claimed = Array.isArray(state.claimedChallenges) ? state.claimedChallenges : [];
  const board = visibleChallenges(state, date);
  return [...board.daily, ...board.weekly]
    .filter((c) => !claimed.includes(c.id))
    .reduce((sum, c) => sum + gemsOf(c.reward), 0);
}

/** Gems on the free track this season that are not claimed yet, reached or not. */
export function passGemsLeft(state = {}, rewards = BATTLE_PASS_REWARDS) {
  const claimed = passOf(state).claimed?.free ?? [];
  return rewards
    .filter((row) => !claimed.includes(row.tier))
    .reduce((sum, row) => sum + gemsOf(row.free), 0);
}

/** The login streak's gems: the total over one run of the table, and the days that pay them. */
export function streakGems(dailyRewards = []) {
  const days = dailyRewards.filter((d) => d.gems > 0);
  return { total: days.reduce((sum, d) => sum + d.gems, 0), days: days.map((d) => d.day), length: dailyRewards.length };
}

const listDays = (days) => (days.length <= 1
  ? String(days[0] ?? '')
  : `${days.slice(0, -1).join(', ')} and ${days[days.length - 1]}`);

const gems = (n) => `${n.toLocaleString()} ${n === 1 ? 'gem' : 'gems'}`;

/**
 * The three routes, in the order a player can act on them tonight. `line` is
 * plain and true at the moment it is read; `route` names the App callback.
 */
export function gemSources(state = {}, { dailyRewards = [], date = new Date(), rewards = BATTLE_PASS_REWARDS } = {}) {
  const challenge = challengeGemsLeft(state, date);
  const streak = streakGems(dailyRewards);
  const pass = passGemsLeft(state, rewards);
  return [
    {
      id: 'challenges',
      title: 'Challenges',
      gems: challenge,
      line: challenge > 0
        ? `${gems(challenge)} on this rotation's challenges, not claimed yet.`
        : 'All claimed this rotation. New ones at the next reset.',
      route: 'onChallenges',
      action: 'Open Challenges',
    },
    {
      id: 'daily',
      title: 'Daily Rewards',
      gems: streak.total,
      line: streak.total > 0
        ? `A ${streak.length}-day login streak pays ${gems(streak.total)}, on days ${listDays(streak.days)}.`
        : 'Coins, cards and packs for showing up.',
      route: 'onDailyRewards',
      action: 'Open Daily Rewards',
    },
    {
      id: 'pass',
      title: 'Battle Pass',
      gems: pass,
      line: pass > 0
        ? `${gems(pass)} left on the free track this season.`
        : 'The free track has paid out its gems this season.',
      route: 'onBattlePass',
      action: 'Open the Battle Pass',
    },
  ];
}
