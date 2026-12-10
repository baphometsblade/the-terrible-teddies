import { SHOP_ITEMS, DAILY_REWARDS } from '@/stores/gameStore';
import { resolveLogin } from '@/lib/loginStreak';
import { comebackFor } from '@/lib/comeback';
import { effectiveDailyGrant } from '@/lib/nextStool';
import { liveNightlyStreak, nextNightlyMilestone } from '@/lib/dailyFight';

// Where a player's next card pack comes from, with real numbers, for the empty
// Card Packs table. Each reads the table that actually grants the pack, so the
// numbers move when the economy does.

/** The cheapest coin-priced pack, and how far `coins` is from it. */
export const nextCoinPack = (coins, items = SHOP_ITEMS) => {
  let item = null;
  for (const i of items) {
    if (i.type === 'pack' && i.currency === 'coins' && (!item || i.price < item.price)) item = i;
  }
  if (!item) return null;
  return { item, short: Math.max(0, item.price - coins), progress: Math.min(1, Math.max(0, coins / item.price)) };
};

/**
 * The cheapest pack sold for gems, at the same odds as a coin pack, and how
 * far `gems` is from it.
 */
export const nextGemPack = (gems, items = SHOP_ITEMS) => {
  let item = null;
  for (const i of items) {
    if (['pack', 'premium', 'legendary'].includes(i.type) && i.currency === 'gems' && (!item || i.price < item.price)) item = i;
  }
  if (!item) return null;
  return { item, short: Math.max(0, item.price - gems) };
};

/**
 * The Battle Pass tier whose reward is packs that the player should look to
 * next: one already reached and not yet claimed, else the lowest still ahead.
 * The free track always, the premium track only if the pass is owned.
 */
export const nextPassPack = ({ seasonXP = 0, claimed = { free: [], premium: [] }, hasPremium = false }, rewards) => {
  const open = [];
  for (const r of rewards) {
    for (const track of hasPremium ? ['free', 'premium'] : ['free']) {
      const reward = r[track];
      if (reward?.type !== 'pack' || claimed[track]?.includes(r.tier)) continue;
      open.push({
        tier: r.tier,
        track,
        packs: reward.amount,
        ready: seasonXP >= r.xpRequired,
        xpToGo: Math.max(0, r.xpRequired - seasonXP),
      });
    }
  }
  return open.find((p) => p.ready) ?? open.find((p) => !p.ready) ?? null;
};

/**
 * The next login-streak day that gives packs, and how many days away it is
 * if the streak is kept. Mirrors checkDailyLogin: a claim the day after the
 * last one extends the streak, one missed night extends it when a shield is
 * banked (`state.streakShields`), and any wider gap restarts it at day 1.
 *
 * The claim waiting today is quoted as checkDailyLogin pays it, from the same
 * functions: the day's row plus the comeback tab's packs that a long absence
 * ends with. `comeback` is true when those packs are part of today's.
 */
export const nextDailyPack = (state = {}, today = new Date(), rewards = DAILY_REWARDS) => {
  const { consecutiveLogins = 0, lastLoginDate = null } = state;
  const claimedToday = lastLoginDate === today.toDateString();
  if (!claimedToday) {
    const resolution = resolveLogin(state, today, rewards.length);
    const back = resolution.usedShield ? null : comebackFor(resolution.gap);
    const { packs } = effectiveDailyGrant({
      reward: rewards[resolution.day - 1],
      streak: resolution.streak,
      comebackPacks: back?.packs || 0,
    });
    if (packs > 0) return { day: resolution.day, packs, inDays: 0, comeback: (back?.packs || 0) > 0 };
  }
  // From tomorrow on: the streak after today's claim, whether it is already
  // in or still waiting (shield included).
  const tomorrowStreak = (claimedToday
    ? (Number(consecutiveLogins) || 0)
    : resolveLogin(state, today, rewards.length).streak) + 1;
  for (let k = 0; k < rewards.length; k++) {
    const day = (tomorrowStreak - 1 + k) % rewards.length;
    if (rewards[day].packs > 0) {
      return { day: day + 1, packs: rewards[day].packs, inDays: k + 1, comeback: false };
    }
  }
  return null;
};

/**
 * The Nightly's next paying night (dailyFight.js: NIGHTLY_MILESTONES, then
 * every NIGHTLY_EVERY.every-th night), the wins still to go, and whether
 * tonight's seat is still open. Built on the live streak, as the briefing
 * reads it. Never null: the streak always has a next paying night.
 */
export const nextNightlyPack = (record = {}, tonightKey) => ({
  ...nextNightlyMilestone(liveNightlyStreak(record, tonightKey)),
  open: !(record?.dailyKey === tonightKey && record?.dailyResult),
});
