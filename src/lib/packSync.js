// The server rolls a pack and prices a shortcut. The client never sends
// card ids. When nobody is signed in, or the books are quiet, the caller
// keeps the local result.

import { supabase } from '@/utils/supabaseClient';
import { REWARD_RETRY_MS } from '@/lib/rewardTicket';
import { askToCharge, sessionIsFor } from '@/lib/gemCharge';

/**
 * `forUserId` is the account whose pack is being opened. The server books the
 * cards to whoever is signed in, so nobody else's session may ask.
 */
export const requestPackRoll = async (nonce, source, forUserId = null) => {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionIsFor(sessionData?.session, forUserId)) return null;
  const { data, error } = await supabase.rpc('settle_pack_open', {
    p_nonce: nonce,
    p_source: source,
  });
  if (error || !data || !Array.isArray(data.card_ids)) return null;
  return data;
};

/**
 * Buy one shortcut for `forUserId`. A receipt, a refusal, or null (gemCharge.js):
 * `{ ok: true, charged, balance, replay }` when the server took the gems,
 * `{ ok: false, reason }` when it took nothing, where `reason` is 'owned' (the
 * account already holds the unlock), 'short' (the purchased pool could not
 * cover the price), 'not-sent' (no call went out) or else the error's own code,
 * and null when nobody knows.
 */
export const syncConvenience = (nonce, sku, forUserId = null) => (
  askToCharge('buy_convenience', { p_nonce: nonce, p_sku: sku }, forUserId)
);

async function withSession(run) {
  try {
    if (!supabase?.auth?.getSession) return null;
    const { data } = await supabase.auth.getSession();
    if (!data?.session) return null;
    return await run();
  } catch {
    return null;
  }
}

async function sessionFor(forUserId) {
  const { data } = await supabase.auth.getSession();
  return sessionIsFor(data?.session, forUserId);
}

/**
 * A server ticket for the house or practice fight that is about to start.
 * `forUserId` is the account the fight was dealt for: another session here
 * must not open a ticket on that account's books.
 */
export const issueRewardTicket = (kind, forUserId = null) => withSession(async () => {
  if (!(await sessionFor(forUserId))) return null;
  const { data, error } = await supabase.rpc('issue_reward_ticket', { p_kind: kind });
  if (error || !data?.ticket_id) return null;
  return data;
});

/**
 * Redeem one ticket as a win. The server refuses a ticket that is still
 * inside the floor; that refusal is retried once, after it.
 */
export const syncPackWin = async (
  ticketId,
  wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  forUserId = null,
) => {
  if (!ticketId) return null;
  return withSession(async () => {
    if (!(await sessionFor(forUserId))) return null;
    let { data, error } = await supabase.rpc('record_pack_win', { p_ticket: ticketId });
    if (!error && data?.reason === 'early') {
      await wait(REWARD_RETRY_MS);
      ({ data, error } = await supabase.rpc('record_pack_win', { p_ticket: ticketId }));
    }
    if (error || !data) return null;
    return data;
  });
};

/** A loss or a walk-away. The ticket cannot be redeemed as a win later. */
export const closeRewardTicket = (ticketId, forUserId = null) => {
  if (!ticketId) return Promise.resolve(null);
  return withSession(async () => {
    if (!(await sessionFor(forUserId))) return null;
    const { data, error } = await supabase.rpc('close_reward_ticket', { p_ticket: ticketId });
    if (error || !data) return null;
    return data;
  });
};
