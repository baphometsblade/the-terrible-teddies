import { beforeEach, describe, it, expect } from 'vitest';
import { settlePastAchievements } from './settleAchievements';
import { ACHIEVEMENTS, normalizeSave, useGameStore } from '@/stores/gameStore';

const UID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const STORAGE_KEY = 'terrible-teddies-storage';
const get = () => useGameStore.getState();

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
});

describe('the sign-in’s look back', () => {
  // A year of play from before any of this was counted.
  const veteran = (extra = {}) => normalizeSave({
    ownerUserId: UID, level: 12, coins: 100, totalWins: 350, totalBattles: 600, bestWinStreak: 11,
    totalDamageDealt: 9000, totalHealingDone: 2000, comebackWins: 4, packOpens: 80, dailyBest: 8, consecutiveLogins: 2,
    completedAchievements: [
      'first_win', 'win_10', 'win_50', 'win_100', 'win_streak_5', 'win_streak_10', 'play_100', 'perfect_win', 'comeback',
      'comeback_3', 'deal_1000_damage', 'heal_500', 'level_10', 'daily_7',
    ],
    ...extra,
  });

  it('pays what an old save had already done, in one announcement', () => {
    useGameStore.setState(veteran());
    const paid = settlePastAchievements(UID);
    expect(paid.map((a) => a.id)).toEqual(['level_25', 'nightly_3', 'nightly_7', 'packs_50']);
    expect(get().coins).toBe(100 + paid.reduce((sum, a) => sum + a.reward, 0));
    expect(get().pendingAchievements).toHaveLength(1);
    expect(get().pendingAchievements[0].name).toBe('4 achievements backdated');
    // Every sign-in runs it, and every token refresh.
    expect(settlePastAchievements(UID)).toEqual([]);
    expect(get().pendingAchievements).toHaveLength(1);
  });

  it('leaves a save that belongs to somebody else alone', () => {
    useGameStore.setState(veteran({ ownerUserId: OTHER }));
    expect(settlePastAchievements(UID)).toEqual([]);
    expect(settlePastAchievements(null)).toEqual([]);
    expect(get().coins).toBe(100);
  });

  // The sign-in's answer can land in a tab that has gone to the background.
  it('pays on top of what another tab has saved since', () => {
    useGameStore.setState(veteran());
    const { version } = useGameStore.persist.getOptions();
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)).state;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      version,
      state: { ...stored, coins: 7000, completedAchievements: [...stored.completedAchievements, 'level_25', 'nightly_3', 'nightly_7'] },
    }));
    expect(settlePastAchievements(UID).map((a) => a.id)).toEqual(['packs_50']);
    expect(get().coins).toBe(7000 + ACHIEVEMENTS.find((a) => a.id === 'packs_50').reward);
  });
});
