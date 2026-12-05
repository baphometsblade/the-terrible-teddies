// What tomorrow's login pays, named, so "next reward in 6h" is a reason to
// come back and not only a clock. The day is the same seven DAILY_REWARDS
// walks: the day after 7 is day 1. The words are what the claim will pay,
// including the streak's coin bonus and a card the collection can no longer
// draw. checkDailyLogin grants from the same function.

import { weekCoinBonus } from './loginStreak';

// A daily card the player cannot be dealt is paid as coins. One figure, so
// the preview and the claim cannot disagree.
export const DAILY_CARD_SUBSTITUTE = 50;

const amount = (n) => Math.max(0, Math.floor(Number(n) || 0));

const join = (parts) => {
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
};

/**
 * The coins, gems, cards and packs one claim pays.
 * `availableCards` is how many unowned collectible cards exist. Omit it to
 * assume the row's cards can all be dealt. `streak` is the streak this claim
 * records, which is what the week bonus is counted from.
 */
export const effectiveDailyGrant = ({
  reward = {},
  streak = 1,
  availableCards = Infinity,
  plaqueCoins = 0,
  comebackCoins = 0,
  comebackPacks = 0,
} = {}) => {
  const asked = amount(reward.cards);
  const available = availableCards === Infinity
    ? asked
    : Math.max(0, Math.floor(Number(availableCards) || 0));
  const granted = Math.min(asked, available);
  const shortfall = asked - granted;
  const base = amount(reward.coins);
  return {
    coins: base + weekCoinBonus(base, streak) + amount(plaqueCoins) + amount(comebackCoins) + shortfall * DAILY_CARD_SUBSTITUTE,
    gems: amount(reward.gems),
    cards: granted,
    packs: amount(reward.packs) + amount(comebackPacks),
    substitutedCards: shortfall,
    bonusCoins: weekCoinBonus(base, streak),
  };
};

/** "75 coins and 1 card", from one grant. */
export const prizeWords = (reward = {}) => {
  const parts = [];
  const coins = amount(reward.coins);
  const gems = amount(reward.gems);
  const cards = amount(reward.cards);
  const packs = amount(reward.packs);
  if (coins) parts.push(`${coins.toLocaleString()} ${coins === 1 ? 'coin' : 'coins'}`);
  if (gems) parts.push(`${gems.toLocaleString()} ${gems === 1 ? 'gem' : 'gems'}`);
  if (cards) parts.push(`${cards.toLocaleString()} ${cards === 1 ? 'card' : 'cards'}`);
  if (packs) parts.push(`${packs.toLocaleString()} ${packs === 1 ? 'card pack' : 'card packs'}`);
  return join(parts);
};

/**
 * The line under a claim. `currentDay` is the day just taken (or the one a
 * reopen is showing as stamped). Day 7 names day 1.
 * `forecast.streak` is the streak tomorrow's claim would record if they come
 * back. `forecast.availableCards` is the unowned collectible pool.
 */
export const tomorrowLine = (currentDay, rewards, forecast = {}) => {
  const table = Array.isArray(rewards) && rewards.length ? rewards : [];
  if (!table.length) return '';
  const length = table.length;
  const day = ((Math.max(1, Math.floor(Number(currentDay) || 1)) - 1) % length) + 1;
  const next = (day % length) + 1;
  const words = prizeWords(effectiveDailyGrant({
    reward: table[next - 1],
    streak: forecast.streak ?? 1,
    availableCards: forecast.availableCards,
    plaqueCoins: forecast.plaqueCoins,
  }));
  return words ? `Tomorrow: ${words}.` : '';
};
