// What a friend invite link comes to, once the server has answered it: what the
// player is told.
//
// useFriendInvite redeems the code a link carried as soon as an account is
// signed in. A refused link (their own, an invite used up, one the bar has no
// record of) used to vanish without a word, and the player never knew why
// nobody was there. The hook decides when the link is spent (it is when the
// server ruled on it, and not when it did not answer: offline, a server error,
// the migration not there yet); this decides what is said of a ruling:
//  - `notice`: the announcement for a ruling, or none. The server's answer is
//    the only thing that is announced: a call that never got one says nothing,
//    because the offline line and the backend notice already say so.
//  - `clear`: whether the answer is a ruling (accepted, or refused for a
//    reason: asking again would be told the same), so the link is spent.
//
// Lazy with the social client it reads its lines from (the hook imports it on
// demand, never on the boot path).

import { SOCIAL_CONTEXT_REASONS } from './client.js';

// A toast over a dialog is one line of title and two of description: the
// budgets the Binder refusal's notice keeps to (BINDER_REFUSED_NOTICE).
export const INVITE_TITLE_MAX = 24;
export const INVITE_LINE_MAX = 48;

export const INVITE_ACCEPTED = Object.freeze({
  title: 'You are in',
  description: 'Their deck is one tap away.',
});
export const INVITE_REFUSED_TITLE = 'Invite refused';
// A refusal this client has no line for (a server newer than it): said as what
// it is. reasonText would call it "Couldn’t reach the server", which is false
// of a server that answered.
export const INVITE_REFUSED_ANY = 'The bar would not take that invite.';

// Answers that are the call failing, not the server ruling: `server` (an error
// raised, a transport failure, a bad status), `unavailable` (no such function,
// or an answer of the wrong shape), `unreachable`, and `unsent` (the session had
// changed before the call went out, so nothing was asked).
const NOT_A_RULING = new Set(['server', 'unavailable', 'unreachable', 'unsent']);

const NOTHING = Object.freeze({ clear: false, notice: null });

const lineFor = (reason) => (
  typeof reason === 'string' && Object.prototype.hasOwnProperty.call(SOCIAL_CONTEXT_REASONS.invite, reason)
    ? SOCIAL_CONTEXT_REASONS.invite[reason]
    : INVITE_REFUSED_ANY
);

/**
 * @param {unknown} result what redeemFriendInvite resolved with
 * @returns {{ clear: boolean, notice: null | { title: string, description: string } }}
 */
export function inviteNotice(result) {
  if (!result || typeof result !== 'object') return NOTHING;
  if (result.ok === true) return { clear: true, notice: INVITE_ACCEPTED };
  if (result.ok !== false || NOT_A_RULING.has(result.reason)) return NOTHING;
  return {
    clear: true,
    notice: { title: INVITE_REFUSED_TITLE, description: lineFor(result.reason) },
  };
}
