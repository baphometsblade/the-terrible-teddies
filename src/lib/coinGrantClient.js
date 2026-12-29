// RPCs for the server coin grants. No amount is sent. A missing session or a
// missing function returns null, and the caller keeps the local grant. A
// receipt that does not parse is not credited. A daily or morning claim that
// went out and was never answered is `{ unanswered: true }`: the caller still
// keeps the local grant, but the server may have made one too.
// extendCoinDoubler is the one that spends, and tells a refusal from no answer.

import { supabase } from '@/utils/supabaseClient';
import { askToCharge, isRefusal, sessionIsFor } from '@/lib/gemCharge';

async function withSession(run, forUserId = null) {
  try {
    if (!supabase?.auth?.getSession || typeof supabase.rpc !== 'function') return null;
    const { data } = await supabase.auth.getSession();
    if (!sessionIsFor(data?.session, forUserId)) return null;
    return await run();
  } catch {
    return null;
  }
}

const call = (fn, args, forUserId = null) => withSession(async () => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return null;
  return data ?? null;
}, forUserId);

export const UNANSWERED = Object.freeze({ unanswered: true });

const claim = (fn) => withSession(async () => {
  try {
    const { data, error, status } = await supabase.rpc(fn);
    if (error) return isRefusal(status) ? null : UNANSWERED;
    return data ?? null;
  } catch {
    return UNANSWERED;
  }
});

export const claimDailyBonus = () => claim('claim_daily_bonus');

export const claimMorningBonus = () => claim('claim_morning_bonus');

/** Buy a day of the Coin Doubler for `forUserId`. A receipt, a refusal, or null (gemCharge.js). */
export const extendCoinDoubler = (nonce, forUserId = null) => (
  askToCharge('extend_coin_doubler', { p_nonce: nonce }, forUserId)
);

/**
 * The doubler and the night on one paid fight, for `forUserId`, whose ticket
 * it was. The server knows it to nobody else.
 */
export const claimVerifiedFightBonus = (ticketId, forUserId = null) => {
  if (!ticketId) return Promise.resolve(null);
  return call('claim_verified_fight_bonus', { p_ticket: ticketId }, forUserId);
};
