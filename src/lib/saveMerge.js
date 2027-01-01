// What the save that is kept takes over from the one it is kept instead of
// (rule 6 in cloudSave.js: both devices moved on, and only one save plays on).
//
// Only what can do nothing but grow, so that taking it over cannot be wrong
// whatever each device did: cards, the most stars either gave a card,
// achievements, cosmetics, and what was bought outright. Coins, gems, XP and
// packs stay the kept save's own. Two devices spend and earn those from one
// starting point, and adding them up would pay that starting point out twice.
//
// The claim ledgers follow from that. A reward paid in amounts on the other
// device is not in the kept save, so it stays open here and can be claimed. A
// reward that was a card or a cosmetic has just come across, so its claim comes
// with it. Everything else the other save holds is in the backup (cloudSave.js).

import { ACHIEVEMENTS, ALL_CARDS } from '@/stores/gameStore';
import { unpaidAchievements } from './achievementProgress';
import { BATTLE_PASS_REWARDS, TRACKS } from './battlePass';
import { DAILY_REWARDS } from './dailyRewardTable';
import { resolveLogin } from './loginStreak';
import { SOLD_FLAGS } from './saveEconomy';

const lacking = (kept, other) => {
  const held = new Set(kept.map(String));
  return other.filter((item) => !held.has(String(item)));
};
const union = (kept, other) => [...kept, ...lacking(kept, other)];

const mostStars = (kept, other) => {
  const stars = { ...kept };
  for (const [id, n] of Object.entries(other)) stars[id] = Math.max(n, stars[id] ?? 0);
  return stars;
};

// The tiles claimed on the other device whose card or cosmetic came across. A
// card the kept save had already is not one of them: its tile still owes this
// save the duplicate's coins. `came`: the cards that did.
const paidInKind = (other, came) => (tier, track) => {
  const reward = BATTLE_PASS_REWARDS.find((row) => row.tier === tier)?.[track];
  if (reward?.type === 'card') return came.has(String(reward.cardId));
  return reward?.type === 'exclusive' && other.unlockedCosmetics.includes(reward.name);
};

// A login claim that dealt cards on the other device, on a day this save has not
// claimed yet: the same day of the seven would deal them here again. The claim
// as this save would have made it, its own streak and shield, or nothing.
const loginDealt = (kept, other) => {
  if (!other.lastLoginDate) return {};
  const mine = resolveLogin(kept, new Date(other.lastLoginDate));
  const day = (Math.max(1, other.consecutiveLogins) - 1) % DAILY_REWARDS.length;
  if (!(mine.gap === null || mine.gap > 0) || mine.day !== day + 1 || !(DAILY_REWARDS[day].cards > 0)) return {};
  return { lastLoginDate: other.lastLoginDate, consecutiveLogins: mine.streak, streakShields: mine.shields };
};

/**
 * `kept`, with what only grows taken over from `other`. Both are whole saves in
 * today's shape (cloudPayload of a normalizeSave). `kept` as it is when one of
 * them has been reset since the other: a reset is the player's way of being rid
 * of exactly these.
 */
export const takeOver = (kept, other) => {
  if ((kept.resetCount ?? 0) !== (other.resetCount ?? 0)) return kept;
  const came = new Set(lacking(kept.ownedCards, other.ownedCards).map(String));
  const next = {
    ...kept,
    ownedCards: union(kept.ownedCards, other.ownedCards),
    cardStars: mostStars(kept.cardStars, other.cardStars),
    unlockedCosmetics: union(kept.unlockedCosmetics, other.unlockedCosmetics),
    coinDoublerExpiresAt: Math.max(kept.coinDoublerExpiresAt ?? 0, other.coinDoublerExpiresAt ?? 0) || null,
  };
  // With the bonus slot, its ledger: the slot is added to a save once.
  for (const flag of [...SOLD_FLAGS, 'firstConvenience']) next[flag] = kept[flag] || other[flag];
  // The kept save's own claim history stays its own. Taking the other copy's
  // mark without its keys would treat a missing past claim as a lost answer.
  next.rewardKeysRecorded = kept.rewardKeysRecorded === true;
  next.rewardSettledThrough = kept.rewardSettledThrough ?? null;
  // The pass is a season's own, and starts again with it.
  if (kept.seasonKey === other.seasonKey) {
    next.hasBattlePassPremium = kept.hasBattlePassPremium || other.hasBattlePassPremium;
    const inKind = paidInKind(other, came);
    next.claimedBattlePassRewards = Object.fromEntries(TRACKS.map((track) => [track, union(
      kept.claimedBattlePassRewards[track],
      other.claimedBattlePassRewards[track].filter((tier) => inKind(tier, track)),
    )]));
  }
  if (came.size > 0) Object.assign(next, loginDealt(kept, other));
  // An achievement pays coins too. One this save has earned by itself is left
  // for the sign-in to pay (settlePastAchievements); one only the other device
  // could have earned comes across as it is, its coins in the backup.
  const owed = new Set(unpaidAchievements(ACHIEVEMENTS, next, ALL_CARDS).map((a) => a.id));
  next.completedAchievements = union(kept.completedAchievements, other.completedAchievements.filter((id) => !owed.has(id)));
  return next;
};
