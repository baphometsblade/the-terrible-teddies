// What the "Check your email" panel says after a sign-up the server wants
// confirmed (Auth.jsx), in the House's voice: plain, since it is about an
// account.
//
// Supabase does one of three things with a sign-up, and answers none of them
// with a session: a new address is sent a link to confirm the account; an
// address whose account was never confirmed is sent a fresh link (signing in
// to it fails until it is confirmed); an address with a confirmed account is
// sent nothing. A screen that told these apart would tell anyone who typed an
// address whether it is registered here, and this is an 18+ game. So the
// panel never guesses. It says what each gets, every time: a link for a new
// address or one not confirmed yet, and nothing for a confirmed account,
// which signs in.
export const SIGN_UP_SENT = Object.freeze({
  // The panel sets the address, in bold, between these two.
  lead: 'If',
  sent: "is new here or not confirmed yet, we've sent it a link to confirm your account. Open it, then sign in. If nothing arrives in a few minutes, check your spam folder.",
  taken: 'An address with a confirmed account gets no email. Sign in with its password.',
});

// The panel's paragraph, without the address, sits above Back to sign in
// and the hand on a 320px phone. signUpCopy.test.js holds it to a line
// (about 35 characters there) past the 213 of the copy it replaced.
export const SIGN_UP_SENT_MAX = 248;

// A confirmation link signs in the browser that opened it. A hand played on
// another device stays on that device until the player signs in there.
export const SIGN_UP_ELSEWHERE =
  'Open the link on this device if you played a hand here. Another browser signs the account in; the hand stays where it was played.';
