import { describe, expect, it } from 'vitest';
import { FRESH_START } from '@/stores/gameStore';
import {
  PRACTICE, PRACTICE_FRESH_COINS, PRACTICE_RESULT_MAX, practiceGate, practiceLead, practiceResult,
} from './practice';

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

describe('practiceLead', () => {
  it('leads a new device with the hand, a played one with the sign-up, and an account with sign-in', () => {
    expect(practiceLead('offer', true)).toBe('practice');
    expect(practiceLead('offer', false)).toBe('signin');
    expect(practiceLead('kept', true)).toBe('signup');
    expect(practiceLead('kept', false)).toBe('signup');
    expect(practiceLead('hidden', true)).toBe('signin');
    expect(practiceLead('hidden', false)).toBe('signin');
  });

  // A sign-up waiting on its confirmation has an account: signing in once the
  // address is confirmed is what keeps the save, never a second sign-up.
  it('leads with sign-in while a sign-up waits on its confirmation', () => {
    for (const gate of ['offer', 'kept', 'hidden']) {
      expect(practiceLead(gate, true, true), gate).toBe('signin');
      expect(practiceLead(gate, false, true), gate).toBe('signin');
    }
  });
});

describe('practiceResult', () => {
  it('names the packs the save holds, one or many', () => {
    expect(practiceResult(1)).toContain('(1 unopened pack)');
    expect(practiceResult(1)).not.toMatch(/packs/);
    expect(practiceResult(3)).toContain('(3 unopened packs)');
    for (const n of [0, 1, 2, 7]) expect(practiceResult(n)).toMatch(/Daily Rewards and the Nightly open too\.$/);
  });

  // The tab carries the packs; Daily Rewards and the Nightly are what an
  // account opens, so they are not listed as the tab's contents.
  it('keeps what the tab carries apart from what an account opens', () => {
    for (const n of [0, 1, 7]) {
      const [carried, opened] = practiceResult(n).split('. ');
      expect(carried).not.toMatch(/Daily Rewards|Nightly/);
      expect(opened).toMatch(/Daily Rewards and the Nightly/);
    }
  });

  it('promises no pack when there is none', () => {
    expect(practiceResult(0)).not.toMatch(/\d/);
    expect(practiceResult(0)).not.toMatch(/pack/);
    expect(practiceResult(undefined)).toBe(practiceResult(0));
    expect(practiceResult(0, { pending: true })).not.toMatch(/\d|pack/);
  });

  // A player whose sign-up is waiting on its email has signed up: the line
  // says what keeps the tab for them, and never asks for a sign-up.
  it('asks a sign-up waiting on its email to confirm and sign in, not to sign up', () => {
    for (const n of [0, 1, 3]) {
      const line = practiceResult(n, { pending: true });
      expect(line).toMatch(/^Confirm the address and sign in/);
      expect(line).not.toMatch(/sign up/i);
    }
    expect(practiceResult(1, { pending: true })).toContain('(1 unopened pack)');
    expect(practiceResult(2, { pending: true })).toContain('(2 unopened packs)');
  });

  // Claims against reality: a new save holds the starting pack, so the line
  // a first hand ends on names it.
  it('names the pack a new save starts with', () => {
    expect(FRESH_START.cardPacks).toBeGreaterThan(0);
    expect(practiceResult(FRESH_START.cardPacks)).toContain(`(${FRESH_START.cardPacks} unopened`);
  });

  it('fits its line for every count up to 99, both forms', () => {
    for (let n = 0; n <= 99; n += 1) {
      expect(practiceResult(n).length, `${n} packs`).toBeLessThanOrEqual(PRACTICE_RESULT_MAX);
      expect(practiceResult(n, { pending: true }).length, `${n} packs, pending`).toBeLessThanOrEqual(PRACTICE_RESULT_MAX);
    }
  });
});

describe('practice copy', () => {
  it('is the house: no exclamation mark, and the button labels fit a phone', () => {
    for (const line of Object.values(PRACTICE)) {
      expect(line).not.toMatch(/!/);
    }
    for (let n = 0; n <= 99; n += 1) {
      expect(practiceResult(n)).not.toMatch(/!/);
      expect(practiceResult(n, { pending: true })).not.toMatch(/!/);
    }
    expect(PRACTICE.offer.length).toBeLessThanOrEqual(24);
    expect(PRACTICE.again.length).toBeLessThanOrEqual(24);
    expect(PRACTICE.wait.length).toBeLessThanOrEqual(28);
    expect(PRACTICE.keep.length).toBeLessThanOrEqual(28);
    expect(PRACTICE.keepPending.length).toBeLessThanOrEqual(28);
    // The notes under the buttons share one line's budget.
    for (const note of [PRACTICE.offerNote, PRACTICE.kept, PRACTICE.pending]) expect(note.length).toBeLessThanOrEqual(90);
    expect(PRACTICE.leave.startsWith('←')).toBe(true);
  });

  // Play Again deals as many hands as the guest wants.
  it('does not promise a single fight', () => {
    expect(PRACTICE.offerNote).not.toMatch(/one fight/);
  });

  // The copy a player with a sign-up waiting on its email sees: they have an
  // account, so none of it asks them to make one.
  it('never asks a sign-up waiting on its email to sign up again', () => {
    expect(PRACTICE.pending).not.toMatch(/sign up/i);
    expect(PRACTICE.keepPending).not.toMatch(/sign up/i);
    expect(PRACTICE.pending).toMatch(/sign in/);
  });
});
