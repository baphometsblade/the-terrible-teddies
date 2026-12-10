// What the "Check your email" panel says after a sign-up the server wants
// confirmed (Auth.jsx), in the House's voice: plain, since it is about an
// account.
//
// Supabase answers an address that already has an account just as it
// answers a new one (no session, and a stand-in user), and sends it no
// email. That is deliberate: a screen that told the two apart would tell
// anyone who typed an address whether it is registered here, and this is an
// 18+ game. So the panel never guesses. It says both, every time: what a new
// address gets, and that one with an account gets nothing and signs in.
export const SIGN_UP_SENT = Object.freeze({
  // The panel sets the address, in bold, between these two.
  lead: 'If',
  sent: "is new here, we've sent it a link to confirm your account. Open it, then sign in. If nothing arrives in a few minutes, check your spam folder.",
  taken: 'If the address already has an account, no email is coming. Sign in with its password instead.',
});

// The panel's paragraph, without the address, sits above Back to sign in
// and the hand on a 320px phone. signUpCopy.test.js holds it to a line
// (about 35 characters there) past the 213 of the copy it replaced.
export const SIGN_UP_SENT_MAX = 248;
