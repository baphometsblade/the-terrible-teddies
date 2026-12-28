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

// No count here: Play Again deals as many hands as the guest wants, so the
// note does not promise one fight.
export const PRACTICE = Object.freeze({
  offer: 'Play a hand first',
  again: 'Another hand',
  wait: 'Play a hand while you wait',
  offerNote: 'No account yet. What you earn stays on this device until you sign up.',
  or: 'Or use an account',
  kept: 'What you played is on this device. Sign up and it stays with the account.',
  // A sign-up waiting on its confirmation email (App holds the address). The
  // player has an account already: what keeps the hand is confirming it and
  // signing in, so nothing they see tells them to sign up again.
  pending: 'Confirm the address and sign in, and what you play here goes with the account.',
  leave: '← Sign in',
  chip: 'Practice',
  keep: 'Sign up to keep the tab',
  keepPending: 'Sign in to keep the tab',
});

// The result panel's line under a practice hand, measured by practice.test.js
// for every pack count the save could plausibly hold, both forms.
export const PRACTICE_RESULT_MAX = 96;

/**
 * What signing up keeps, from the live save: the unopened packs it holds
 * (all of them: a guest has no menu to open one from). Named from the save,
 * so it never promises a pack that is not there. What the tab carries is in
 * the brackets; Daily Rewards and the Nightly are what an account opens, so
 * they get a sentence of their own.
 * `pending`: a sign-up is waiting on its confirmation email, so the step
 * that keeps the tab is confirming and signing in, not signing up.
 */
export function practiceResult(packs, { pending = false } = {}) {
  const n = Math.max(0, Math.floor(Number(packs) || 0));
  const carried = n === 0 ? '' : ` (${n} unopened ${n === 1 ? 'pack' : 'packs'})`;
  if (pending) return `Confirm the address and sign in, and the tab comes with you${carried}.`;
  return `Sign up and the tab comes with you${carried}. Daily Rewards and the Nightly open too.`;
}

/**
 * Which button leads the sign-in screen (the one brass button).
 * 'practice' — a new device that can sit down: the hand is the way in.
 * 'signup' — a hand was played here: the sign-up that keeps it.
 * 'signin' — everything else: a device that belongs to an account, and a
 *   sign-up waiting on its confirmation (`pending`), whose next step is
 *   signing in once the address is confirmed.
 */
export function practiceLead(gate, canPractice, pending = false) {
  if (pending) return 'signin';
  if (gate === 'offer') return canPractice ? 'practice' : 'signin';
  if (gate === 'kept') return 'signup';
  return 'signin';
}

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
