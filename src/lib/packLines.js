import { BONUS_EVERY, EARNED_OPENS_PER_DAY } from './packEconomy.js';

// The Card Packs table's words.
//
// The pack reveal's summary chips: one line each, picked once per reveal.
//
// Card-agnostic on purpose (lead-decisions s1): these sit under a pull of
// random cards, so they name no card and say nothing about how one looks.
// {n} is the number of new cards (1-10), {coins} the coins duplicates paid.
// The first line of each pool is also the fixed fallback.

export const PACK_REVEAL_NEW = [
  '{n} new. Don’t make a scene.',
  '{n} new. None of them sober.',
  '{n} new. The regulars are staring.',
  '{n} new. Nobody’s leaving alone.',
  '{n} new. Mind the broken glass.',
  '{n} new. Crying in the toilets.',
  '{n} new. Someone’s going to puke.',
];

export const PACK_REVEAL_DUPES = [
  '+{coins} coins. Repeat customers.',
  '+{coins} coins. We know that face.',
  '+{coins} coins. Back for seconds.',
  '+{coins} coins for the usuals.',
  '+{coins} coins. You’ve got a type.',
];

// The slot is a chip that wraps inside itself; the deck's budget for each line.
export const PACK_REVEAL_MAX_CHARS = 34;

// The index to use for a pool: a random one that is not `last` when the pool
// has a choice. `rand` is injectable for tests.
export function pickIndex(pool, last = -1, rand = Math.random) {
  if (pool.length < 2) return 0;
  let i = Math.floor(rand() * pool.length);
  if (i === last) i = (i + 1) % pool.length;
  return i;
}

// The two lines of one reveal, as indexes (so the caller can remember them).
export function pickRevealLines(last = { fresh: -1, dupes: -1 }, rand = Math.random) {
  return {
    fresh: pickIndex(PACK_REVEAL_NEW, last.fresh, rand),
    dupes: pickIndex(PACK_REVEAL_DUPES, last.dupes, rand),
  };
}

export const freshLine = (index, n) => PACK_REVEAL_NEW[index].replace('{n}', String(n));
export const dupesLine = (index, coins) => PACK_REVEAL_DUPES[index].replace('{coins}', String(coins));

// Coins that were not for a duplicate, and what they were for: a fact each, so
// neither has a pool. The bonus is packEconomy's one pack in BONUS_EVERY; the
// other is the login streak's, paid on the day's first open.
export const bonusLine = (coins) => `+${coins} coins. One pack in ${BONUS_EVERY}.`;
export const streakLine = (coins) => `+${coins} coins. First pack today.`;

// The table once the day's opens are used (packEconomy's EARNED_OPENS_PER_DAY,
// counted per local day). A rule and a time, said plainly. {resetIn} is
// resetTimer.js's getTimeUntilReset(false, now): local midnight, the same day
// the cap counts. The skip line names the gem unlock that lifts the cap
// (convenience.js's instant_open), with its price passed in from that table:
// a fact about the Shop, not a hurry. Relative import above, because e2e
// imports this file and '@/' does not resolve there.
export const OPENS_CAP_TITLE = 'Cut off till midnight';
export const opensCapRule = () => `You’ve used today’s ${EARNED_OPENS_PER_DAY} pack opens.`;
export const opensCapBack = (resetIn) => `More at midnight, in ${resetIn}. Your packs keep.`;
export const opensCapSkip = (gems) => `Instant open lifts the limit: ${gems} gems, once, in the Shop.`;
export const opensCapAfter = (resetIn) => `That was today’s last open. More at midnight, in ${resetIn}.`;
export const opensPaceLine = () => 'The house is rolling packs too fast. Give it a moment.';
export const OPENS_CAP_TITLE_MAX = 28;
export const OPENS_CAP_LINE_MAX = 64;

// The empty table's Nightly row, from packSources.nextNightlyPack: the next
// paying night of the streak (dailyFight.js's NIGHTLY_MILESTONES, then every
// NIGHTLY_EVERY.every-th night), the wins still to go, and whether tonight's
// seat is still open.
export const nightlySource = ({ night, packs, left, open }) => ({
  title: `Nightly streak of ${night} · ${packs} pack${packs === 1 ? '' : 's'}`,
  detail: left === 1
    ? (open ? 'Win tonight’s fight for it.' : 'Win tomorrow’s fight for it.')
    : `Win ${left} nights running, ${open ? 'starting tonight' : 'from tomorrow'}.`,
});
export const NIGHTLY_SOURCE_TITLE_MAX = 36;
export const NIGHTLY_SOURCE_LINE_MAX = 48;

// The empty table's login row, on a night whose claim includes the comeback
// tab's packs (packSources.nextDailyPack's `comeback`; comeback.js): today's
// reward, and the reason it holds a pack. Same slot as the Nightly row's.
export const DAILY_COMEBACK_LINE = 'Today’s daily reward, for coming back.';
