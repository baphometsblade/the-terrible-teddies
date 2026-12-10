// Who PostHog should hold this device as, once auth has settled. Pure, so the
// decision can be tested apart from the SDK; src/utils/analytics.js applies it
// (syncIdentity) to the identity the SDK holds, which is stored on the device
// and so shared by every tab: a sign-out in one tab is seen by the next page
// load in any other.
//
// Never asked while auth is loading. The session is null then for every
// player, and taking that for a sign-out made every guest page load a new
// person and re-identified every signed-in one.

/**
 * The steps, in order, that bring PostHog's identity in line with the
 * session: 'reset' (let go of the account it holds, under a new anonymous
 * id) and 'identify' (tie this device's id to the account).
 *
 * @param {string|null} uid  the signed-in account's id, or null for none
 * @param {{ distinctId?: string, identified?: boolean }} [held]  who the SDK
 *   holds: its distinct id, and whether that is an identified account
 * @returns {Array<'reset'|'identify'>}
 */
export function identitySteps(uid, held = {}) {
  const identified = held?.identified === true;
  if (!uid) return identified ? ['reset'] : [];
  if (held?.distinctId === uid) return [];
  return identified ? ['reset', 'identify'] : ['identify'];
}
