// What a friend invite link comes to, once the server has answered it: what the
// player is told, and whether the link is spent.
//
// App redeems the code a link carried as soon as the player is signed in. It
// used to drop the code on any answer at all and announce only a success, so a
// refused link (their own, an invite used up, one the bar has no record of)
// vanished without a word and the player never knew why nobody was there.
//
// Two things are decided here, apart from the effect that acts on them:
//  - `notice`: the announcement for a ruling, or none. The server's answer is
//    the only thing that is announced: a call that never got one says nothing,
//    because the offline line and the backend notice already say so.
//  - `clear`: whether the stored code goes. It goes when the server ruled on it
//    (accepted, or refused for a reason: asking again would be told the same),
//    and stays when it did not (offline, a server error, the migration not
//    there yet), so the next start of the game in this tab tries it again. That
//    cannot loop: App redeems once for each sign-in, and nothing a redemption
//    writes is a thing that triggers one.
//
// Lazy with the social client it reads its lines from (App imports both on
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
// or an answer of the wrong shape) and `unreachable`.
const NOT_A_RULING = new Set(['server', 'unavailable', 'unreachable']);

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
