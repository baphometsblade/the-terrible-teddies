// What the result panel names as the reason for one more fight, picked once
// when an ordinary fight ends (GameBoard), from the store as the fight left
// it. The first that applies, in this order:
//   near    a wins or fights quest on the visible board, three or fewer to go
//   amount  a damage or cards quest, as an amount to go (a fight cannot
//           promise these, so they are never "one fight" away)
//   bonus   an all-clear bonus waiting to be claimed (daily before weekly)
//   claim   any other challenge reward waiting to be claimed
//   streak  what the next win pays, on a running streak, only when nothing
//           would scale it (no Coin Doubler running, no night armed), so the
//           figure is exactly what recordBattleResult pays
// or null, which it also is when the counters are stamped for another day or
// week than `now`. The board is the visible one (visibleChallenges), so a quest
// rerolled away is never named. Pure, relative imports, no store import.

import {
  ALL_CLEAR_BONUS, allClearReady, challengeProgress, challengesReady, rewardWords, weekKeyOf,
} from '../stores/challenges.js';
import { visibleChallenges } from './questReroll.js';
import { battleCoins } from './battleCoins.js';
import { ONE_MORE } from './oneMoreLines.js';

/** The most a count quest may have left and still be named as near. */
export const NEAR_LEFT = 3;

// The quests one fight moves by one, and what that one is called.
const NEAR_UNIT = Object.freeze({ dailyWins: 'win', weeklyWins: 'win', dailyGames: 'fight' });
// The quests named as an amount to go, and the line that names them.
const AMOUNT_LINE = Object.freeze({ dailyDamage: 'damage', dailyCardsPlayed: 'cards' });

const has = (table, key) => Object.prototype.hasOwnProperty.call(table, key);
// A period's counters belong to another day or week than `now`: stamped, and
// not with now's key. A null stamp is a period never anchored, which the store
// counts as current (syncPeriods), so this does too.
const stale = (stamp, key) => stamp != null && stamp !== key;
const rewardOf = (challenge) => rewardWords(challenge.reward.type, challenge.reward.amount);

const bonusLine = (period) => ({
  id: 'bonus',
  line: ONE_MORE.bonus({
    period,
    gems: rewardWords('gems', ALL_CLEAR_BONUS[period].gems),
    coins: rewardWords('coins', ALL_CLEAR_BONUS[period].coins),
  }),
});

/**
 * `state` is the store's state (or any object carrying its counters, claim
 * ledger, rerolls, streak, doubler and armed night). Returns { id, line } or
 * null.
 */
export function oneMoreFor(state = {}, { won = false, now = new Date() } = {}) {
  // recordBattleResult stamps the counters from its own clock, a moment
  // before `now`. A fight that ends on the stroke of midnight (or of Monday)
  // leaves them stamped with the period just gone while `now` shows the next
  // one's board: say nothing rather than score one against the other.
  if (stale(state.dailyStatsDate, now.toDateString()) || stale(state.weeklyStatsDate, weekKeyOf(now))) {
    return null;
  }
  const board = visibleChallenges(state, now);
  const claimed = Array.isArray(state.claimedChallenges) ? state.claimedChallenges : [];
  const open = [...board.daily, ...board.weekly].filter(
    (c) => !claimed.includes(c.id) && challengeProgress(c, state) < c.target,
  );
  const leftOf = (c) => c.target - challengeProgress(c, state);

  // The smallest number left wins; a tie keeps the board's order.
  let near = null;
  for (const c of open) {
    if (!has(NEAR_UNIT, c.stat)) continue;
    const left = leftOf(c);
    if (left > NEAR_LEFT) continue;
    if (!near || left < near.left) near = { c, left };
  }
  if (near) {
    return {
      id: 'near',
      line: ONE_MORE.near({ left: near.left, unit: NEAR_UNIT[near.c.stat], name: near.c.name, reward: rewardOf(near.c) }),
    };
  }

  // The smallest share of its target left wins; a tie keeps the board's order.
  let amount = null;
  for (const c of open) {
    if (!has(AMOUNT_LINE, c.stat)) continue;
    const left = leftOf(c);
    const share = left / c.target;
    if (!amount || share < amount.share) amount = { c, left, share };
  }
  if (amount) {
    const line = ONE_MORE[AMOUNT_LINE[amount.c.stat]]({ left: amount.left, name: amount.c.name, reward: rewardOf(amount.c) });
    return { id: 'amount', line };
  }

  if (allClearReady(board.daily, state, claimed, ALL_CLEAR_BONUS.daily)) return bonusLine('daily');
  if (allClearReady(board.weekly, state, claimed, ALL_CLEAR_BONUS.weekly)) return bonusLine('weekly');
  const ready = challengesReady(board, state, claimed);
  if (ready > 0) return { id: 'claim', line: ONE_MORE.claim({ n: ready }) };

  const streak = Math.floor(Number(state.currentWinStreak) || 0);
  const doubling = typeof state.coinDoublerExpiresAt === 'number' && state.coinDoublerExpiresAt > now.getTime();
  if (won && streak >= 1 && !doubling && !state.eventArmed) {
    return { id: 'streak', line: ONE_MORE.streak({ win: battleCoins(true, streak + 1), loss: battleCoins(false, 0) }) };
  }
  return null;
}
