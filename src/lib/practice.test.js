import { describe, expect, it } from 'vitest';
import { FRESH_START } from '@/stores/gameStore';
import { PRACTICE, PRACTICE_FRESH_COINS, practiceGate } from './practice';

const fresh = {
  ownerUserId: null,
  totalBattles: 0,
  totalWins: 0,
  totalLosses: 0,
  level: 1,
  xp: 0,
  seasonXP: 0,
  coins: PRACTICE_FRESH_COINS,
};

describe('practiceGate', () => {
  it('offers a hand on a device nobody owns and nobody has played', () => {
    expect(practiceGate(fresh)).toBe('offer');
    expect(practiceGate({ ...fresh, ownerUserId: undefined })).toBe('offer');
  });

  it('hides the offer once the save belongs to an account', () => {
    expect(practiceGate({ ...fresh, ownerUserId: 'account-1' })).toBe('hidden');
    expect(practiceGate({ ...fresh, ownerUserId: 'account-1', totalBattles: 4, coins: 900 })).toBe('hidden');
  });

  it('keeps a hand that was played here before anyone signed up', () => {
    expect(practiceGate({ ...fresh, totalBattles: 1 })).toBe('kept');
    expect(practiceGate({ ...fresh, totalWins: 1 })).toBe('kept');
    expect(practiceGate({ ...fresh, totalLosses: 1 })).toBe('kept');
    expect(practiceGate({ ...fresh, level: 2 })).toBe('kept');
    expect(practiceGate({ ...fresh, xp: 20 })).toBe('kept');
    expect(practiceGate({ ...fresh, seasonXP: 20 })).toBe('kept');
    expect(practiceGate({ ...fresh, coins: PRACTICE_FRESH_COINS + 5 })).toBe('kept');
  });

  it('uses the same starting coins as a fresh save', () => {
    expect(PRACTICE_FRESH_COINS).toBe(FRESH_START.coins);
  });

  it('says nothing when there is no save to read', () => {
    expect(practiceGate(null)).toBe('hidden');
  });
});

describe('practice copy', () => {
  it('is the house: no exclamation mark, and the button labels fit a phone', () => {
    for (const line of Object.values(PRACTICE)) {
      expect(line).not.toMatch(/!/);
    }
    expect(PRACTICE.offer.length).toBeLessThanOrEqual(24);
    expect(PRACTICE.keep.length).toBeLessThanOrEqual(28);
    expect(PRACTICE.leave.startsWith('←')).toBe(true);
  });
});
