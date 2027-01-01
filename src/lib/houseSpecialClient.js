// RPCs for House Specials. No progress and no coin amount leave the page.

import { supabase } from '@/utils/supabaseClient';
import { sessionIsFor } from '@/lib/gemCharge';
import { parseSpecialBoard, parseSpecialClaim } from './houseSpecials.js';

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

export const fetchSpecialBoard = (forUserId = null) => withSession(async () => {
  const { data, error } = await supabase.rpc('house_specials_board');
  if (error) return { failed: true };
  return parseSpecialBoard(data);
}, forUserId);

export const claimHouseSpecial = (id, forUserId = null) => withSession(async () => {
  const { data, error } = await supabase.rpc('claim_house_special', { p_id: id });
  if (error) return null;
  return parseSpecialClaim(data);
}, forUserId);
