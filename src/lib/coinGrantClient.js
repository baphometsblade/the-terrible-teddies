// RPCs for the server coin grants. No amount is sent. A missing session or a
// missing function returns null, and the caller keeps the local grant. A
// receipt that does not parse is not credited.

import { supabase } from '@/utils/supabaseClient';

async function withSession(run) {
  try {
    if (!supabase?.auth?.getSession || typeof supabase.rpc !== 'function') return null;
    const { data } = await supabase.auth.getSession();
    if (!data?.session) return null;
    return await run();
  } catch {
    return null;
  }
}

const call = (fn, args) => withSession(async () => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return null;
  return data ?? null;
});

export const claimDailyBonus = () => call('claim_daily_bonus');

export const claimMorningBonus = () => call('claim_morning_bonus');

export const extendCoinDoubler = (nonce) => call('extend_coin_doubler', { p_nonce: nonce });

export const claimVerifiedFightBonus = (ticketId) => {
  if (!ticketId) return Promise.resolve(null);
  return call('claim_verified_fight_bonus', { p_ticket: ticketId });
};
