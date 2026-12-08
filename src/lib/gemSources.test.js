import { describe, it, expect } from 'vitest';
import { challengeGemsLeft, passGemsLeft, streakGems, gemSources } from './gemSources';
import { getDailyChallenges, getWeeklyChallenges } from '@/stores/challenges';
import { BATTLE_PASS_REWARDS } from './battlePass';
import { DAILY_REWARDS } from '@/stores/gameStore';

// Claims against reality: every number the closed gem shop prints is read off
// the table that pays it, so these derive their expectations from the same
// tables rather than restating a figure.

const day = new Date(2026, 11, 8, 20, 0, 0);
const rotation = [...getDailyChallenges(day), ...getWeeklyChallenges(day)];
const gemsIn = (list) => list.reduce((n, c) => n + (c.reward?.type === 'gems' ? c.reward.amount : 0), 0);

describe('challengeGemsLeft', () => {
  it('is every gem on this rotation with nothing claimed', () => {
    expect(challengeGemsLeft({}, day)).toBe(gemsIn(rotation));
  });

  it('drops what is claimed, and only that', () => {
    const paying = rotation.filter((c) => c.reward?.type === 'gems');
    if (paying.length === 0) return;
    const claimed = [paying[0].id, 'w_all_bonus', 'not-a-challenge'];
    expect(challengeGemsLeft({ claimedChallenges: claimed }, day)).toBe(gemsIn(rotation) - paying[0].reward.amount);
  });

  it('is zero once the whole rotation is claimed', () => {
    expect(challengeGemsLeft({ claimedChallenges: rotation.map((c) => c.id) }, day)).toBe(0);
  });
});

describe('passGemsLeft', () => {
  const free = BATTLE_PASS_REWARDS.filter((r) => r.free?.type === 'gems');
  const total = free.reduce((n, r) => n + r.free.amount, 0);

  it('is the free track\'s gems on a fresh pass', () => {
    expect(total).toBeGreaterThan(0);
    expect(passGemsLeft({})).toBe(total);
  });

  it('ignores premium claims and drops free ones', () => {
    const claimedBattlePassRewards = { free: [free[0].tier], premium: free.map((r) => r.tier) };
    expect(passGemsLeft({ claimedBattlePassRewards })).toBe(total - free[0].free.amount);
  });
});

describe('streakGems', () => {
  it('adds the days of the login table that pay gems', () => {
    const paying = DAILY_REWARDS.filter((d) => d.gems > 0);
    expect(streakGems(DAILY_REWARDS)).toEqual({
      total: paying.reduce((n, d) => n + d.gems, 0),
      days: paying.map((d) => d.day),
      length: DAILY_REWARDS.length,
    });
  });
});

describe('gemSources', () => {
  it('prints the numbers it computed, in plain House copy', () => {
    const sources = gemSources({}, { dailyRewards: DAILY_REWARDS, date: day });
    expect(sources.map((s) => s.id)).toEqual(['challenges', 'daily', 'pass']);
    const byId = Object.fromEntries(sources.map((s) => [s.id, s]));
    expect(byId.challenges.gems).toBe(challengeGemsLeft({}, day));
    expect(byId.pass.gems).toBe(passGemsLeft({}));
    expect(byId.daily.gems).toBe(streakGems(DAILY_REWARDS).total);
    for (const s of sources) {
      if (s.gems > 0) expect(s.line).toContain(s.gems.toLocaleString());
      expect(s.line).not.toMatch(/!/);
      expect(s.line.length).toBeLessThanOrEqual(70);
    }
    for (const d of streakGems(DAILY_REWARDS).days) expect(byId.daily.line).toContain(String(d));
  });

  it('says so when a source has paid out, and never prints zero gems', () => {
    const state = {
      claimedChallenges: rotation.map((c) => c.id),
      claimedBattlePassRewards: { free: BATTLE_PASS_REWARDS.map((r) => r.tier), premium: [] },
    };
    const sources = gemSources(state, { dailyRewards: [], date: day });
    for (const s of sources) {
      expect(s.gems).toBe(0);
      expect(s.line).not.toMatch(/\b0 gems\b/);
    }
  });
});
