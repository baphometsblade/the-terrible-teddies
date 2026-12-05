// What the shop, the pack table, the odds dialog and the bar tab say about
// pity. The numbers are packEconomy's, because a screen that quotes a rate
// from a string beside the roll is how the posted odds drifted once already.
//
// Pity is a floor, not a drop rate. A pack with nothing rare or better is a
// quiet pack and advances the counter. The quiet pack that reaches
// PITY_EVERY upgrades one card to rare (PITY_RARITY), then the counter
// resets. A natural rare, epic or legendary resets it too. Gems do not move
// the counter. "Within N more quiet packs" counts the guarantee, so a counter
// of 7 with a floor of 10 is three quiet packs away, and 9 or more means the
// next quiet pack is the one.

import {
  BONUS_EVERY, DIMINISHED_RATE, PITY_EVERY, SELLBACK_FULL_CAP, SELLBACK_RATE,
} from './packEconomy';

const whole = (value) => Math.max(0, Math.floor(Number(value) || 0));

/** "6th", "11th", "23rd". The bonus line is "every 6th pack". */
export const ordinal = (n) => {
  const v = whole(n);
  const mod100 = v % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${v}th`;
  switch (v % 10) {
    case 1: return `${v}st`;
    case 2: return `${v}nd`;
    case 3: return `${v}rd`;
    default: return `${v}th`;
  }
};

/**
 * Where this player's pity counter sits against the floor.
 * `due` means the next quiet pack is the guaranteed rare.
 */
export const pityState = (pity, every = PITY_EVERY) => {
  const floor = every > 1 ? every : PITY_EVERY;
  const raw = whole(pity);
  const due = raw >= floor - 1;
  const dry = Math.min(raw, floor - 1);
  return { dry, left: floor - dry, due, every: floor };
};

/** The player's own counter, in one House sentence. No exclamation mark. */
export const pityProgressLine = (pity) => {
  const { dry, left, due, every } = pityState(pity);
  if (due) return 'The next quiet pack guarantees a rare.';
  if (dry <= 0) return `A rare is guaranteed within ${every} quiet packs.`;
  const packs = dry === 1 ? 'pack' : 'packs';
  const more = left === 1 ? '1 more quiet pack' : `${left} more quiet packs`;
  return `${dry} quiet ${packs} since a rare or better. A rare is guaranteed within ${more}.`;
};

/** The rule, posted beside the odds. The floor and the bonus cadence. */
export const pityRuleLine = () =>
  `A rare or better lands at least every ${PITY_EVERY} quiet packs. Every ${ordinal(BONUS_EVERY)} pack pays a coin bonus.`;

/**
 * The bar tab's working: sell-back, the bonus and the pity floor, all from
 * the figures the roll uses. "Half of that" only while the diminished rate
 * is exactly half the full one.
 */
export const packHouseLine = () => {
  const full = Math.round(SELLBACK_RATE * 100);
  const halved = Math.abs(DIMINISHED_RATE * 2 - SELLBACK_RATE) < 1e-9;
  const after = halved ? 'half of that' : `${Math.round(DIMINISHED_RATE * 100)}%`;
  return `Sell-back pays ${full}% until ${SELLBACK_FULL_CAP.toLocaleString()} coins in a day, then ${after}. ${pityRuleLine()} Gem packs use the same numbers.`;
};
