// What tomorrow's login pays, named, so "next reward in 6h" is a reason to
// come back and not only a clock. The day is the same seven DAILY_REWARDS
// walks: the day after 7 is day 1. The words are the prize, plain.

const amount = (n) => Math.max(0, Math.floor(Number(n) || 0));

const join = (parts) => {
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
};

/** "75 coins and 1 card", from one row of the daily table. */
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
 */
export const tomorrowLine = (currentDay, rewards) => {
  const table = Array.isArray(rewards) && rewards.length ? rewards : [];
  if (!table.length) return '';
  const length = table.length;
  const day = ((Math.max(1, Math.floor(Number(currentDay) || 1)) - 1) % length) + 1;
  const next = (day % length) + 1;
  const words = prizeWords(table[next - 1]);
  return words ? `Tomorrow: ${words}.` : '';
};
