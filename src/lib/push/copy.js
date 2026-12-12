// What the Pings switch says when turning pings on does not take: one line for
// each reason a refusal can arrive with. enablePushSubscription gives
// 'install', 'denied', 'unsupported' (no key, or no push in this browser),
// 'unavailable' (the server has no such function, or answered with something
// that is not an answer) and 'failed' (the call did not work: no network, a
// server error, a refused session), and hands on what the account's
// save_push_subscription answers: 'slow' (more than ten saves in an hour),
// 'missing' (no keys, or an address that is not https) and 'unsupported'
// (https, but not one of the push services the bar sends through).
//
// The House is deadpan, and a limit or an error is plain: what happened, and
// what is left to do about it. No exclamation marks, and nothing shouted:
// that is Chuck's. Plain data with no imports, so a test can read it alone.

export const PUSH_NOTES = Object.freeze({
  install: 'Add to Home Screen to get pings. Safari only rings an installed app.',
  denied: 'The browser said no. The toggle stays off.',
  unsupported: "This browser's push service is not one the bar can reach. The toggle stays off.",
  unavailable: 'Pings are not open on this server yet.',
  failed: 'The bar could not keep that subscription. Try again in a moment.',
  slow: 'Too many tries this hour. Try again in an hour.',
  missing: 'The browser gave the bar a subscription it could not use. The toggle stays off.',
});

// For a reason this page has not heard of: a server newer than the bundle in
// the player's browser can answer with one.
export const PUSH_NOTE_FALLBACK = 'The bar could not keep that subscription.';

// An own-property lookup, never `PUSH_NOTES[reason]`: a reason of
// 'constructor' or 'toString' would otherwise come back as a function.
export const pushNote = (reason) => (
  typeof reason === 'string' && Object.prototype.hasOwnProperty.call(PUSH_NOTES, reason)
    ? PUSH_NOTES[reason]
    : PUSH_NOTE_FALLBACK
);
