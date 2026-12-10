// One free reroll a day and one a week, and after it the paid ones the day
// allows. The rotating board stays the date-seeded pick from challenges.js;
// each reroll swaps one showing quest for one that has not shown this period,
// and the swaps are applied in the order they were made. A swap is ignored
// once its day or week key no longer matches. Nothing here writes the store.
// The replacement is hashed from the period and the quest, so two devices
// rerolling the same quest land on the same one.
//
// The record keeps the free reroll's swap where it always was (`dailySwap`,
// `weeklySwap`) and the paid swaps after it in `dailyPaid` / `weeklyPaid`,
// written only once there is one. A save from before paid swaps were kept is
// therefore already in the current shape: its swap is a list of one, and
// reading it changes nothing, so nothing is written on load and the cloud
// save's fingerprint of it does not move.

import {
  DAILY_POOL, WEEKLY_POOL, getDailyChallenges, getWeeklyChallenges, challengeProgress, weekKeyOf,
} from '../stores/challenges';

export { weekKeyOf, DAILY_POOL, WEEKLY_POOL };

export const emptyRerolls = () => ({
  dailyKey: null,
  weeklyKey: null,
  dailyUsed: 0,
  weeklyUsed: 0,
  dailySwap: null,
  weeklySwap: null,
});

const PERIODS = {
  daily: { pool: DAILY_POOL, pick: getDailyChallenges, key: (date) => date.toDateString(), seed: 'd' },
  weekly: { pool: WEEKLY_POOL, pick: getWeeklyChallenges, key: (date) => weekKeyOf(date), seed: 'w' },
};

const asSwap = (raw) => (
  raw && typeof raw.from === 'string' && typeof raw.to === 'string' && raw.from !== raw.to
    ? { from: raw.from, to: raw.to }
    : null
);

// Every swap brings in a quest that has not shown this period, so a period
// can never hold more swaps than its pool has quests. A longer list is not
// one this game wrote.
const asSwapList = (raw, pool) => (
  Array.isArray(raw) ? raw.map(asSwap).filter(Boolean).slice(0, pool.length) : []
);

/** A saved reroll record with a shape the board can read. */
export const normalizeRerolls = (raw) => {
  const blank = emptyRerolls();
  if (!raw || typeof raw !== 'object') return blank;
  const read = {
    dailyKey: typeof raw.dailyKey === 'string' ? raw.dailyKey : null,
    weeklyKey: typeof raw.weeklyKey === 'string' ? raw.weeklyKey : null,
    dailyUsed: raw.dailyUsed === 1 ? 1 : 0,
    weeklyUsed: raw.weeklyUsed === 1 ? 1 : 0,
    dailySwap: asSwap(raw.dailySwap),
    weeklySwap: asSwap(raw.weeklySwap),
  };
  const dailyPaid = asSwapList(raw.dailyPaid, DAILY_POOL);
  const weeklyPaid = asSwapList(raw.weeklyPaid, WEEKLY_POOL);
  if (dailyPaid.length) read.dailyPaid = dailyPaid;
  if (weeklyPaid.length) read.weeklyPaid = weeklyPaid;
  return read;
};

/**
 * Every swap made this period, in order: the free reroll's, then the paid
 * ones. None when the record is from another day or week.
 */
export const swapsFor = (rerolls, period, date = new Date()) => {
  const spec = PERIODS[period];
  if (!spec || rerolls?.[`${period}Key`] !== spec.key(date)) return [];
  const free = rerolls[`${period}Swap`];
  return [...(free ? [free] : []), ...(rerolls[`${period}Paid`] ?? [])];
};

/** The showing list with one swap applied, or the list unchanged when the swap does not fit. */
export const applySwap = (picked, pool, swap) => {
  if (!swap) return picked.slice();
  const next = pool.find((challenge) => challenge.id === swap.to);
  if (!next) return picked.slice();
  if (!picked.some((challenge) => challenge.id === swap.from)) return picked.slice();
  if (picked.some((challenge) => challenge.id === next.id)) return picked.slice();
  return picked.map((challenge) => (challenge.id === swap.from ? next : challenge));
};

function hashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * A quest from the pool that is not showing and was not swapped out this
 * period (`gone`), stable for this seed and quest.
 */
export const replacementFor = (pool, shown, fromId, seed, gone = []) => {
  const excluded = new Set([...shown.map((challenge) => challenge.id), ...gone]);
  const options = pool.filter((challenge) => !excluded.has(challenge.id));
  if (!options.length) return null;
  const index = hashString(`${seed}|${fromId}`) % options.length;
  return { from: fromId, to: options[index].id };
};

/**
 * Today's and this week's boards, with every reroll whose key still matches
 * applied in order, and how many free rerolls are left. A record from another
 * day is ignored here rather than wiped, so opening the panel writes nothing.
 */
export const visibleChallenges = (state = {}, date = new Date()) => {
  const rerolls = normalizeRerolls(state.questRerolls);
  const board = (period) => swapsFor(rerolls, period, date).reduce(
    (list, swap) => applySwap(list, PERIODS[period].pool, swap),
    PERIODS[period].pick(date),
  );
  return {
    daily: board('daily'),
    weekly: board('weekly'),
    dailyLeft: rerolls.dailyKey === PERIODS.daily.key(date) ? 1 - rerolls.dailyUsed : 1,
    weeklyLeft: rerolls.weeklyKey === PERIODS.weekly.key(date) ? 1 - rerolls.weeklyUsed : 1,
  };
};

// The swap for `fromId`, or null when it may not be rerolled: not showing,
// already claimed, or already finished. Finished quests stay: a reroll is for
// one you do not want to do, not a way to throw away a reward.
const swapFor = (state, period, fromId, date, seed) => {
  const shown = visibleChallenges(state, date)[period];
  const target = shown.find((challenge) => challenge.id === fromId);
  if (!target) return null;
  const claimed = Array.isArray(state.claimedChallenges) ? state.claimedChallenges : [];
  if (claimed.includes(fromId)) return null;
  if (challengeProgress(target, state) >= target.target) return null;
  const gone = swapsFor(normalizeRerolls(state.questRerolls), period, date).map((swap) => swap.from);
  return replacementFor(PERIODS[period].pool, shown, fromId, seed, gone);
};

/**
 * The next reroll record after the free reroll swaps `fromId`, or null when
 * it is refused: the free one already used, or the quest may not be rerolled.
 */
export const rerollPatch = (state = {}, period, fromId, date = new Date()) => {
  const spec = PERIODS[period];
  if (!spec) return null;
  if (visibleChallenges(state, date)[`${period}Left`] < 1) return null;
  const key = spec.key(date);
  const swap = swapFor(state, period, fromId, date, `${spec.seed}|${key}`);
  if (!swap) return null;
  const prev = normalizeRerolls(state.questRerolls);
  const next = { ...prev, [`${period}Key`]: key, [`${period}Used`]: 1, [`${period}Swap`]: swap };
  // Paid swaps kept from an earlier day or week belong to that one.
  if (prev[`${period}Key`] !== key) delete next[`${period}Paid`];
  return next;
};

/**
 * The next reroll record after a paid reroll swaps `fromId`, added after the
 * swaps already made, or null when it is refused: the free reroll not used
 * yet, or the quest may not be rerolled. `nth` is the day's paid reroll
 * count, which seeds the pick. The day's cap and the price are the store's.
 */
export const paidRerollPatch = (state = {}, period, fromId, date = new Date(), nth = 0) => {
  const spec = PERIODS[period];
  if (!spec) return null;
  if (visibleChallenges(state, date)[`${period}Left`] > 0) return null;
  const prev = normalizeRerolls(state.questRerolls);
  const paid = prev[`${period}Paid`] ?? [];
  if (paid.length >= spec.pool.length) return null;
  const swap = swapFor(state, period, fromId, date, `paid|${spec.key(date)}|${nth}`);
  if (!swap) return null;
  return { ...prev, [`${period}Paid`]: [...paid, swap] };
};
