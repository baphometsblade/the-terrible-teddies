import { describe, expect, it } from 'vitest';
import { SIGN_UP_SENT, SIGN_UP_SENT_MAX } from './signUpCopy';

// The panel as Auth sets it, around the address.
const panel = (address) => `${SIGN_UP_SENT.lead} ${address} ${SIGN_UP_SENT.sent} ${SIGN_UP_SENT.taken}`;

// The "Check your email" panel after a sign-up the server wants confirmed.
// Supabase answers an address that already has an account just as it
// answers a new one, and sends it nothing: the panel cannot tell which it
// was, and must not try, so it says both, every time.
describe('the sign-up panel', () => {
  it('tells a new address to open the link it was sent, then sign in', () => {
    expect(SIGN_UP_SENT.lead).toBe('If');
    expect(SIGN_UP_SENT.sent).toMatch(/^is new here, /);
    expect(SIGN_UP_SENT.sent).toMatch(/link/);
    expect(SIGN_UP_SENT.sent).toMatch(/sign in/);
  });

  it('tells an address that already has an account that no email is coming, and to sign in instead', () => {
    expect(SIGN_UP_SENT.taken).toMatch(/already has an account/);
    expect(SIGN_UP_SENT.taken).toMatch(/no email/);
    expect(SIGN_UP_SENT.taken).toMatch(/Sign in .*instead/);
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
});
