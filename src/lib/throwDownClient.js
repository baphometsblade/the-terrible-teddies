// RPCs for deck throw-downs. The deck posted is the ten the builder holds;
// the server checks the shape again and stores the filed ids.

import { supabase } from '@/utils/supabaseClient';
import { sessionIsFor } from '@/lib/gemCharge';
import { parseThrowPost, parseThrowRead, parseThrowSit } from './throwDown.js';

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

export const postThrowDown = (deck, forUserId = null) => withSession(async () => {
  const { data, error } = await supabase.rpc('post_throw_down', { p_deck: deck });
  if (error) return data && typeof data === 'object' ? data : null;
  return parseThrowPost(data) || data;
}, forUserId);

export const readThrowDown = (code, forUserId = null) => withSession(async () => {
  const { data, error } = await supabase.rpc('read_throw_down', { p_code: code });
  if (error) return null;
  return parseThrowRead(data);
}, forUserId);

export const sitThrowDown = (code, forUserId = null) => withSession(async () => {
  const { data, error } = await supabase.rpc('sit_throw_down', { p_code: code });
  if (error) return data && typeof data === 'object' ? data : null;
  return parseThrowSit(data) || data;
}, forUserId);

export const collectThrowHostPay = (forUserId = null) => withSession(async () => {
  const { data, error } = await supabase.rpc('collect_throw_host_pay');
  if (error || !data || data.ok !== true) return null;
  if (!Number.isInteger(data.coins) || data.coins < 0 || data.coins > 100000) return null;
  return Object.freeze({ coins: data.coins, replay: data.replay === true });
}, forUserId);
