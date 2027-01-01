import { describe, expect, it } from 'vitest';
import { SIGN_UP_ELSEWHERE, SIGN_UP_SENT, SIGN_UP_SENT_MAX } from './signUpCopy';

// The panel as Auth sets it, around the address.
const panel = (address) => `${SIGN_UP_SENT.lead} ${address} ${SIGN_UP_SENT.sent} ${SIGN_UP_SENT.taken}`;

// The "Check your email" panel after a sign-up the server wants confirmed.
// Supabase sends a link to a new address, sends a fresh one to an address
// whose account was never confirmed, and sends nothing to an address with a
// confirmed account. The panel must not tell anyone which of the three an
// address is, so it says what each gets, every time.
describe('the sign-up panel', () => {
  it('tells a new address, or one not confirmed yet, to open the link it was sent, then sign in', () => {
    expect(SIGN_UP_SENT.lead).toBe('If');
    expect(SIGN_UP_SENT.sent).toMatch(/^is new here or not confirmed yet, /);
    expect(SIGN_UP_SENT.sent).toMatch(/link/);
    expect(SIGN_UP_SENT.sent).toMatch(/sign in/);
  });

  // An address whose account was never confirmed is sent a new link, and
  // signing in to it fails until it is confirmed: "no email is coming, sign
  // in instead" was wrong twice over for it.
  it('says only an address with a confirmed account gets no email, and that it signs in', () => {
    expect(SIGN_UP_SENT.taken).toMatch(/\bconfirmed account\b/);
    expect(SIGN_UP_SENT.taken).toMatch(/no email/);
    expect(SIGN_UP_SENT.taken).toMatch(/Sign in with its password/);
  });

  it('is the house: plain, no exclamation mark, nothing shouted', () => {
    for (const line of Object.values(SIGN_UP_SENT)) {
      expect(line).not.toMatch(/!/);
      expect(line).not.toMatch(/\b[A-Z]{2,}\b/);
    }
  });

  // Above Back to sign in and the hand on a 320px phone. The copy this
  // replaced was 213 characters; this may run a line longer, no more.
  it('runs at most a line longer than the copy it replaced', () => {
    expect(SIGN_UP_SENT_MAX).toBeLessThanOrEqual(213 + 35);
    expect(panel('').length).toBeLessThanOrEqual(SIGN_UP_SENT_MAX);
  });

  it('says a hand stays on the device that played it when the link opens elsewhere', () => {
    expect(SIGN_UP_ELSEWHERE).toMatch(/this device/);
    expect(SIGN_UP_ELSEWHERE).toMatch(/Another browser/);
    expect(SIGN_UP_ELSEWHERE).not.toMatch(/!/);
  });
});
