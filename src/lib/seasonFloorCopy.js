// What the house says once the server has opened a season. The shut-door
// lines live in seasonDoorCopy.js and stay there: this module is only the
// party that is already on the floor. It does not read a clock. The caller
// passes the countdown string, the end timestamp and the boost from the
// server row. No percentages: rarity odds stay on PACK_ODDS, and a screen
// that posts them reads that table.

import { formatSeasonEnd } from '@/utils/season';

export const FLOOR_KICKER = 'On the floor';
export const FLOOR_BUTTON = 'The Naughty List';
export const FLOOR_DUE = 'Last call. The server has not closed the door yet.';

// Two is "twice", not "two times". Past ten the digits are the boost itself.
const TIMES = [
  '',
  '',
  'twice',
  'three times',
  'four times',
  'five times',
  'six times',
  'seven times',
  'eight times',
  'nine times',
  'ten times',
];

/** The brass line. Empty when there is no countdown to show. */
export const floorClock = (clock) => (clock ? `Leaves in ${clock}` : '');

/** How many of the list the player already holds. Empty when the list is empty. */
export const floorProgress = (owned, total) => {
  const all = Math.max(0, Math.floor(Number(total) || 0));
  const have = Math.min(all, Math.max(0, Math.floor(Number(owned) || 0)));
  if (!all) return '';
  if (have >= all) return `All ${all} are on your list.`;
  return `${have} of ${all} on your list.`;
};

/** Ids in `owned`. Compared as strings, so a numeric catalog id still matches. */
export const ownedOf = (cardIds, owned) => {
  const held = new Set((owned || []).map((id) => String(id)));
  return (cardIds || []).reduce((n, id) => n + (held.has(String(id)) ? 1 : 0), 0);
};

/**
 * Within-rarity weight, in words taken from the server's boost. Empty when
 * the boost does not favour the party (1, or anything that is not a number).
 * This is not a drop rate: rarity odds do not move.
 */
export const weightLine = (boost) => {
  const n = Number(boost);
  if (!Number.isFinite(n) || n <= 1) return '';
  const word = Number.isInteger(n) && TIMES[n] ? TIMES[n] : `${n} times`;
  return `A party card is drawn ${word} as often as an ordinary card of the same rarity. The rarity odds do not move.`;
};

/** Where the cards are, and that a bought pack and an earned pack share it. */
export const floorPacks = (boost) => {
  const weight = weightLine(boost);
  if (!weight) return 'In every pack while the party is on. A pack you buy and a pack you earn use the same odds.';
  return `In every pack while the party is on. ${weight} A pack you buy and a pack you earn use that same weight.`;
};

/** The end, in the player's own clock. Empty when the server sent no end. */
export const closesLine = (endsAt, options) => {
  const t = Date.parse(endsAt || '');
  if (!Number.isFinite(t)) return '';
  const when = formatSeasonEnd(new Date(t), options);
  return when ? `Closes ${when}.` : '';
};
