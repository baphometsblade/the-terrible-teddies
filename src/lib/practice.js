// A hand dealt before an account exists. The age door has already been
// answered: this module never decides that. It only says whether this device
// may sit down, and the words the house uses when it does.
//
// The fight writes the ordinary local save. Signing up adopts that save
// (bindToUser claims a save with no owner). A device that already belongs to
// an account does not get the offer: playing here would change that account's
// save while it was signed out.

// The coin balance a new save starts with. practice.test.js fails if this
// drifts from FRESH_START, so the gate and the store cannot disagree. Kept
// here, rather than imported, so a Playwright spec can read the copy without
// loading the store (and the Supabase client) into Node.
export const PRACTICE_FRESH_COINS = 500;

export const PRACTICE = Object.freeze({
  offer: 'Play a hand first',
  offerNote: 'Chuck deals one fight. No account yet. What you earn stays on this device until you sign up.',
  kept: 'That hand is on this device. Sign up and it stays with the account.',
  leave: '← Sign in',
  chip: 'Practice',
  keep: 'Sign up to keep the tab',
  result: 'This tab stays on this device until you sign up.',
});

/**
 * 'offer' — a new device, nothing played, sit down.
 * 'kept' — a hand was played here and nobody owns the save yet.
 * 'hidden' — this device's save belongs to an account. Sign in.
 */
export function practiceGate(state) {
  if (!state || state.ownerUserId) return 'hidden';
  const played = (Number(state.totalBattles) || 0) > 0
    || (Number(state.totalWins) || 0) > 0
    || (Number(state.totalLosses) || 0) > 0
    || (Number(state.level) || 1) > 1
    || (Number(state.xp) || 0) > 0
    || (Number(state.seasonXP) || 0) > 0
    || (Number(state.coins) || 0) > PRACTICE_FRESH_COINS;
  return played ? 'kept' : 'offer';
}
