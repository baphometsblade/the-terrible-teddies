import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { takeOver } from './saveMerge';
import { cloudPayload } from './saveBinding';
import { BATTLE_PASS_REWARDS } from './battlePass';
import { DAILY_REWARDS } from './dailyRewardTable';
import { AMOUNTS } from './saveEconomy';
import { ACHIEVEMENTS, coinsForDuplicate, keptThroughReset, normalizeSave, scratchGameStore } from '@/stores/gameStore';
import { getCurrentSeason, getSeason } from '@/utils/season';

const NOW = new Date(2026, 10, 12, 12);
const TODAY = NOW.toDateString();
const daysAgo = (n) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - n, 12).toDateString();
const SEASON = getCurrentSeason(NOW).key;
const STARTERS = normalizeSave({}).ownedCards;

const save = (over = {}) => cloudPayload(normalizeSave({ seasonKey: SEASON, seasonXP: 0, ...over }));
const tile = (track, type) => BATTLE_PASS_REWARDS.find((row) => row[track].type === type);
const starters = (...more) => [...STARTERS, ...more];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('what the kept save takes over', () => {
  it('every card, the most stars, every cosmetic, and nothing twice', () => {
    const kept = save({ ownedCards: starters(165), cardStars: { 1: 2, 2: 1 }, unlockedCosmetics: ['Gold Border'] });
    const other = save({ ownedCards: starters(52, 72, 165), cardStars: { 1: 1, 2: 3, 3: 1 }, unlockedCosmetics: ['Gold Border', 'Teddy Emote'] });
    const next = takeOver(kept, other);
    expect(next.ownedCards).toEqual(starters(165, 52, 72));
    expect(next.cardStars).toEqual({ 1: 2, 2: 3, 3: 1 });
    expect(next.unlockedCosmetics).toEqual(['Gold Border', 'Teddy Emote']);
  });

  // Read off what a reset keeps, as holdsPaidItems reads it, so that the next
  // thing sold for good is decided on here too.
  it('every flag that was paid for, whichever of the two holds it', () => {
    const flags = Object.entries(keptThroughReset(save(), NOW)).filter(([, value]) => value === false).map(([key]) => key);
    expect(flags).toContain('storageUnlocked');
    expect(flags).toContain('hasBattlePassPremium');
    for (const flag of flags) {
      if (flag === 'rewardKeysRecorded') continue;
      expect(takeOver(save(), save({ [flag]: true }))[flag], flag).toBe(true);
      expect(takeOver(save({ [flag]: true }), save())[flag], flag).toBe(true);
      expect(takeOver(save(), save())[flag], flag).toBe(false);
    }
    expect(takeOver(save(), save({ rewardKeysRecorded: true })).rewardKeysRecorded).toBe(false);
    expect(takeOver(save({ rewardKeysRecorded: true }), save()).rewardKeysRecorded).toBe(true);
  });

  it('the Coin Doubler that runs longer', () => {
    const ends = NOW.getTime() + 3_600_000;
    expect(takeOver(save(), save({ coinDoublerExpiresAt: ends })).coinDoublerExpiresAt).toBe(ends);
    expect(takeOver(save({ coinDoublerExpiresAt: ends }), save({ coinDoublerExpiresAt: ends - 1 })).coinDoublerExpiresAt).toBe(ends);
    expect(takeOver(save(), save()).coinDoublerExpiresAt).toBeNull();
  });

  it('no amount, no count and no other ledger: those are one save\'s own', () => {
    const kept = save({ coins: 900, gems: 12, level: 6, xp: 10, seasonXP: 500, cardPacks: 1, totalWins: 9 });
    const other = save({
      coins: 4000, gems: 300, level: 5, xp: 300, seasonXP: 900, cardPacks: 7, premiumPacks: 2, legendaryPacks: 1, totalWins: 40,
      claimedLevelRewards: [2, 3], claimedPlaques: ['plaque_10'], nailedPlaques: ['plaque_10'],
      claimedChapters: ['story_first_round'], claimedSets: ['common'], claimedStarSets: ['common'],
      claimedChallenges: ['d1'], crawlClaimedWeek: 'w', catchUpWeek: 'w', morningAfterDate: TODAY,
      ownedCards: starters(99),
    });
    const next = takeOver(kept, other);
    for (const key of [...AMOUNTS, 'level', 'xp']) expect(next[key], key).toBe(kept[key]);
    const moved = Object.keys(next).filter((key) => JSON.stringify(next[key]) !== JSON.stringify(kept[key]));
    expect(moved).toEqual(['ownedCards']);
  });

  it('nothing at all across a reset, which is the player\'s way of being rid of it', () => {
    const kept = save({ resetCount: 1 });
    expect(takeOver(kept, save({ ownedCards: starters(99), decksUnlocked: true }))).toBe(kept);
  });

  it('nothing more the second time: a decision can be made twice', () => {
    const other = save({
      ownedCards: starters(7, 99), lastLoginDate: TODAY, consecutiveLogins: 2, hasBattlePassPremium: true,
      completedAchievements: ['perfect_win'], claimedBattlePassRewards: { free: [1], premium: [1] },
    });
    const once = takeOver(save({ lastLoginDate: daysAgo(1), consecutiveLogins: 1 }), other);
    expect(takeOver(once, other)).toEqual(once);
  });
});

describe('the claims that come with it', () => {
  const cardTile = tile('premium', 'card');
  const premium = (over) => save({ hasBattlePassPremium: true, seasonXP: 20_000, ...over });

  it('a Battle Pass tile that was a card or a cosmetic is claimed with it; one that paid an amount is still open, and pays once', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const cosmetic = tile('premium', 'exclusive');
    const coins = tile('premium', 'coins');
    const other = premium({
      ownedCards: starters(cardTile.premium.cardId),
      unlockedCosmetics: [cosmetic.premium.name],
      claimedBattlePassRewards: { free: [1, 2], premium: [cardTile.tier, cosmetic.tier, coins.tier] },
    });
    const next = takeOver(premium({ claimedBattlePassRewards: { free: [2], premium: [] } }), other);
    expect(next.claimedBattlePassRewards).toEqual({ free: [2], premium: [cardTile.tier, cosmetic.tier] });

    const store = scratchGameStore(next);
    const before = store.getState().coins;
    expect(store.getState().claimBattlePassTier(cardTile.tier, 'premium')).toMatchObject({ ok: false });
    expect(store.getState().claimBattlePassTier(coins.tier, 'premium')).toMatchObject({ coins: coins.premium.amount });
    expect(store.getState().claimBattlePassTier(coins.tier, 'premium')).toMatchObject({ ok: false });
    expect(store.getState().coins).toBe(before + coins.premium.amount);
  });

  it('a tile whose card this save had already still owes it the duplicate\'s coins', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const owned = starters(cardTile.premium.cardId);
    const next = takeOver(premium({ ownedCards: owned }), premium({
      ownedCards: owned, claimedBattlePassRewards: { free: [], premium: [cardTile.tier] },
    }));
    expect(next.claimedBattlePassRewards.premium).toEqual([]);
    const store = scratchGameStore(next);
    expect(store.getState().claimBattlePassTier(cardTile.tier, 'premium'))
      .toMatchObject({ alreadyOwned: true, coins: coinsForDuplicate(cardTile.premium.cardId) });
  });

  it('the pass of another season stays with it, and its cards do not', () => {
    const next = takeOver(save(), premium({
      seasonKey: getSeason(2).key, ownedCards: starters(cardTile.premium.cardId),
      claimedBattlePassRewards: { free: [], premium: [cardTile.tier] },
    }));
    expect(next.ownedCards).toContain(cardTile.premium.cardId);
    expect([next.hasBattlePassPremium, next.claimedBattlePassRewards]).toEqual([false, { free: [], premium: [] }]);
  });

  describe('the daily login', () => {
    const cardDay = DAILY_REWARDS.find((row) => row.cards > 0).day;
    const plainDay = DAILY_REWARDS.find((row) => row.day > 1 && row.cards === 0).day;
    const onDay = (day, over = {}) => ({
      kept: save({ lastLoginDate: daysAgo(1), consecutiveLogins: day - 1 }),
      other: save({ lastLoginDate: TODAY, consecutiveLogins: day, ownedCards: starters(99), ...over }),
    });

    it('a day that dealt cards is claimed with them, so it does not deal more', () => {
      const { kept, other } = onDay(cardDay);
      const next = takeOver(kept, other);
      expect([next.lastLoginDate, next.consecutiveLogins]).toEqual([TODAY, cardDay]);
      vi.useFakeTimers({ toFake: ['Date'], now: NOW });
      expect(scratchGameStore(next).getState().checkDailyLogin()).toBeNull();
    });

    it('a day that paid only amounts can still be claimed here', () => {
      const { kept, other } = onDay(plainDay);
      const next = takeOver(kept, other);
      expect([next.lastLoginDate, next.consecutiveLogins]).toEqual([kept.lastLoginDate, plainDay - 1]);
      vi.useFakeTimers({ toFake: ['Date'], now: NOW });
      const paid = scratchGameStore(next).getState().checkDailyLogin();
      expect(paid.day).toBe(plainDay);
    });

    it('never shortens this save\'s streak, or moves a claim it made itself', () => {
      const { kept, other } = onDay(cardDay);
      // A week further on, at the same day of the seven: its own count goes on.
      expect(takeOver({ ...kept, consecutiveLogins: cardDay + 6 }, other).consecutiveLogins).toBe(cardDay + 7);
      // At another day of the seven its own claim is still to come.
      expect(takeOver({ ...kept, consecutiveLogins: cardDay + 7 }, other).lastLoginDate).toBe(kept.lastLoginDate);
      const today = { ...kept, lastLoginDate: TODAY, consecutiveLogins: 9 };
      expect(takeOver(today, other)).toMatchObject({ lastLoginDate: TODAY, consecutiveLogins: 9 });
    });
  });

  it('an achievement this save has earned is left for it to be paid; one it could not have earned comes across, unpaid', () => {
    const reward = (id) => ACHIEVEMENTS.find((a) => a.id === id).reward;
    const more = Array.from({ length: 9 }, (_, i) => 100 + i);
    const other = save({ ownedCards: starters(...more), completedAchievements: ['collect_20', 'perfect_win'] });
    const next = takeOver(save({ completedAchievements: [] }), other);
    expect(next.completedAchievements).toEqual(['perfect_win']);
    const store = scratchGameStore(next);
    const before = store.getState().coins;
    store.getState().settleAchievements({ together: true });
    expect(store.getState().completedAchievements).toEqual(['perfect_win', 'collect_20']);
    expect(store.getState().coins).toBe(before + reward('collect_20'));
    store.getState().settleAchievements({ together: true });
    expect(store.getState().coins).toBe(before + reward('collect_20'));
  });
});
