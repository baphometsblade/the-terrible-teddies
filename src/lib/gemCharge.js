// The calls that take bought gems on the server: buy_convenience for the
// shortcuts, extend_coin_doubler for the Coin Doubler. The store has already
// taken the price from the balance here and keeps the quote pending until it
// knows what the server did (adoptConvenienceReceipt), so the three things
// that can have happened are kept apart:
//
//   { ok: true, charged, balance, replay }  the server took the gems
//   { ok: false, reason }                   the server took nothing; 'owned'
//                                           when the account has it already
//   null                                    nobody knows
//
// Refusals and lost answers used to come back alike, as null. A player paying
// with earned gems, which the server does not hold, then collected quotes for
// charges that had never happened, and a real reversal of a matching size
// was put down to them instead of being applied.

import { supabase } from '@/utils/supabaseClient';

const NOT_SENT = Object.freeze({ ok: false, reason: 'not-sent' });

/**
 * Whether `session` may act for the save of `userId`. The session is looked
 * up after the press, and by then another player may have signed in here:
 * theirs are the gems it would spend. A save with no account yet (null) goes
 * with whoever is signed in, who is about to be given it.
 */
export const sessionIsFor = (session, userId) => {
  if (!session) return false;
  const who = session.user?.id;
  return !userId || !who || who === userId;
};

// supabase-js answers a request that never got through with status 0 and an
// empty code, and an unreadable 200 with an error and status 200. A 5xx or a
// 408 can hide a charge that did go through. Any other 4xx is a refusal: the
// function raised and its transaction was rolled back (PT403 is a 403, PT429
// a 429, 22023 a 400), or the call was turned away before it ran.
const readAnswer = ({ data, error, status }) => {
  if (!error) return data ?? null;
  if (status >= 400 && status < 500 && status !== 408) {
    // buy_convenience's own words. Its code is the one for too few gems as well.
    if (error.message === 'already owned') return { ok: false, reason: 'owned' };
    return { ok: false, reason: String(error.code || status) };
  }
  return null;
};

export const askToCharge = async (fn, args, forUserId = null) => {
  let session = null;
  try {
    session = (await supabase.auth.getSession()).data?.session ?? null;
  } catch { /* no session to send with */ }
  if (!sessionIsFor(session, forUserId)) return NOT_SENT;
  try {
    return readAnswer(await supabase.rpc(fn, args));
  } catch {
    return null;
  }
};
