// The server rolls a pack and prices a shortcut. The client never sends
// card ids. When nobody is signed in, or the books are quiet, the caller
// keeps the local result.

import { supabase } from '@/utils/supabaseClient';
import { REWARD_RETRY_MS } from '@/lib/rewardTicket';

export const requestPackRoll = async (nonce, source) => {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData?.session) return null;
  const { data, error } = await supabase.rpc('settle_pack_open', {
    p_nonce: nonce,
    p_source: source,
  });
  if (error || !data || !Array.isArray(data.card_ids)) return null;
  return data;
};

// The two refusals buy_convenience raises (PT403, with these messages) that
// say the server took nothing, which the store has to know to put its own
// charge right: the account already holds the unlock, or the price was not
// in the purchased pool (earned gems never reach it). Any other error,
// another PT403 included (a walk with nothing to skip), is not told apart.
const convenienceRefusal = (error) => {
  if (error?.code !== 'PT403') return null;
  const said = String(error.message || '');
  if (/already owned/i.test(said)) return { ok: true, owned: true };
  if (/not enough gems/i.test(said)) return { ok: false, short: true };
  return null;
};

/**
 * The server's answer to a shortcut the caller has already charged locally:
 * its receipt (`charged`, `balance`, `replay`), `{ ok: true, owned: true }`
 * when the account already holds the unlock, `{ ok: false, short: true }`
 * when the purchased pool could not cover the price, and null for anything
 * else (nobody signed in, a call that failed or an answer of another shape),
 * which leaves the caller's charge to the next reconcile.
 */
export const syncConvenience = async (nonce, sku) => {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData?.session) return null;
  const { data, error } = await supabase.rpc('buy_convenience', {
    p_nonce: nonce,
    p_sku: sku,
  });
  if (error) return convenienceRefusal(error);
  if (!data) return null;
  return data;
};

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

/** A server ticket for the house or practice fight that is about to start. */
export const issueRewardTicket = (kind) => withSession(async () => {
  const { data, error } = await supabase.rpc('issue_reward_ticket', { p_kind: kind });
  if (error || !data?.ticket_id) return null;
  return data;
});

/**
 * Redeem one ticket as a win. The server refuses a ticket that is still
 * inside the floor; that refusal is retried once, after it.
 */
export const syncPackWin = async (ticketId, wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); })) => {
  if (!ticketId) return null;
  return withSession(async () => {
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
export const closeRewardTicket = (ticketId) => {
  if (!ticketId) return Promise.resolve(null);
  return withSession(async () => {
    const { data, error } = await supabase.rpc('close_reward_ticket', { p_ticket: ticketId });
    if (error || !data) return null;
    return data;
  });
};
