// What a friend invite link comes to, once the server has refused it: what the
// player is told.
//
// useFriendInvite redeems the code a link carried as soon as an account is
// signed in, and it alone decides when the link is spent and when it is asked
// for again (`inviteUnanswered`, friends.js: a try nobody answered, a pace
// refusal included, keeps the link and says nothing). A refused link (their own,
// an invite used up, one the bar has no record of) used to vanish without a
// word, and the player never knew why nobody was there. This decides what is
// said of an answer the hook has settled, and the server refused:
//  - `notice`: the announcement for a ruling, or none. Only a ruling of the
//    server is announced. An accepted invite is the welcome App opens, with its
//    own line; a call that got no answer is told by the offline line and the
//    backend notice, which is why this never says it.
//
// Lazy with the social client it reads its lines from (the hook imports it on
// demand, never on the boot path).

import { SOCIAL_CONTEXT_REASONS } from './client.js';
import { inviteUnanswered } from './friends.js';

// A toast over a dialog is one line of title and two of description: the
// budgets the Binder refusal's notice keeps to (BINDER_REFUSED_NOTICE).
export const INVITE_TITLE_MAX = 24;
export const INVITE_LINE_MAX = 48;

export const INVITE_REFUSED_TITLE = 'Invite refused';
// A refusal this client has no line for (a server newer than it): said as what
// it is. reasonText would call it "Couldn’t reach the server", which is false
// of a server that answered.
export const INVITE_REFUSED_ANY = 'The bar would not take that invite.';

// Settled without a ruling: the call failing in a way asking again would not
// mend, `unavailable` (no such function, or an answer of the wrong shape) and
// `unreachable`. The link is spent and nothing is said, since nothing was ruled.
// The answers that say nothing about the invite and are asked again (`server`,
// `unsent`, `slow`) are the hook's own, `inviteUnanswered`, and are not said
// here either.
const NOT_A_RULING = new Set(['unavailable', 'unreachable']);

const NOTHING = Object.freeze({ notice: null });

const lineFor = (reason) => (
  typeof reason === 'string' && Object.prototype.hasOwnProperty.call(SOCIAL_CONTEXT_REASONS.invite, reason)
    ? SOCIAL_CONTEXT_REASONS.invite[reason]
    : INVITE_REFUSED_ANY
);

/**
 * @param {unknown} result what redeemFriendInvite resolved with
 * @returns {{ notice: null | { title: string, description: string } }}
 */
export function inviteNotice(result) {
  if (!result || typeof result !== 'object' || result.ok !== false) return NOTHING;
  if (inviteUnanswered(result) || NOT_A_RULING.has(result.reason)) return NOTHING;
  return { notice: { title: INVITE_REFUSED_TITLE, description: lineFor(result.reason) } };
}
