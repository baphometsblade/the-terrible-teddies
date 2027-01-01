// The server rolls a pack and prices a shortcut. The client never sends
// card ids. When nobody is signed in, or the books are quiet, the caller
// keeps the local result.

import { supabase } from '@/utils/supabaseClient';
import { REWARD_RETRY_MS } from '@/lib/rewardTicket';
import { askToCharge, isRefusal, sessionIsFor } from '@/lib/gemCharge';
import { browserLocalStorage } from '@/lib/safeStorage';

// How long the player waits on one request for the roll. There are two, so a
// pack opens within twice this whatever the connection does.
export const PACK_ROLL_MS = 6000;

const UNANSWERED = { unanswered: true };

// The rolls that went out and have not been dealt here, by nonce, beside the
// save: whose and what kind of pack (`of`), and until when a pack may still be
// waiting on it (`out`). The server may have rolled it, and its cards are then
// owned in its books and would never be dealt as new again, so the next pack of
// the kind asks for that roll and not for another. Kept from before the first
// request, because the page can be closed while it is out; and nobody else's
// while it is out, or one roll would be dealt to two packs.
const ROLLS_KEY = 'terrible-teddies-pack-rolls';
// Both requests and room to spare: after it, the page that asked is gone.
const ROLL_OUT_MS = 3 * PACK_ROLL_MS;

const keptRolls = () => {
  try {
    const rolls = JSON.parse(browserLocalStorage().getItem(ROLLS_KEY));
    return rolls && typeof rolls === 'object' && !Array.isArray(rolls) ? rolls : {};
  } catch {
    return {};
  }
};

// Storage that takes nothing keeps them in memory, for as long as the page lives.
const writeRolls = (rolls) => {
  if (Object.keys(rolls).length) browserLocalStorage().setItem(ROLLS_KEY, JSON.stringify(rolls));
  else browserLocalStorage().removeItem(ROLLS_KEY);
};

/** The nonce of a roll of this kind the account is still owed and no pack is waiting on, or null. */
export const keptRoll = (account, source, now = Date.now()) => {
  const owed = Object.entries(keptRolls()).find(([, roll]) => {
    const left = Number(roll?.out) - now;
    return roll?.of === `${account}:${source}` && !(left > 0 && left <= ROLL_OUT_MS);
  });
  return owed ? owed[0] : null;
};

/** Keep a roll: `out` while a pack waits on it, and owed to the next one once it is not. */
export const keepRoll = (account, source, nonce, { out = false } = {}) => {
  writeRolls({ ...keptRolls(), [nonce]: { of: `${account}:${source}`, out: out ? Date.now() + ROLL_OUT_MS : 0 } });
};

export const dropRoll = (nonce) => {
  const { [nonce]: kept, ...rest } = keptRolls();
  if (kept !== undefined) writeRolls(rest);
};

// `answer` when it comes in time, or undefined. It may still come later.
const within = async (ms, answer) => {
  let timer;
  try {
    return await Promise.race([answer, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The server's roll of one pack: its receipt, null when it gave none (nobody is
 * signed in, a refusal, a backend without the function), or
 * `{ unanswered: true }` when the call went out and nobody knows what became of
 * it. After PACK_ROLL_MS it is asked a second time with the same nonce, which
 * the server rolls once however often it hears it, and whichever answer comes
 * first is the roll. An answer that comes after both is not looked at: by then
 * the pack has been rolled here.
 *
 * `forUserId` is the account whose pack is being opened. The server books the
 * cards to whoever is signed in, so nobody else's session may ask.
 */
export const requestPackRoll = async (nonce, source, forUserId = null) => {
  let waiting = true;
  const ask = async () => {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      // The session can be the slow part. Nobody wants the roll any more, and
      // asked for now it would be booked for nothing.
      if (!waiting) return UNANSWERED;
      if (!sessionIsFor(sessionData?.session, forUserId)) return null;
      const { data, error, status } = await supabase.rpc('settle_pack_open', {
        p_nonce: nonce,
        p_source: source,
      });
      // Lost on the way, or a gateway that gave up: the server may have rolled
      // the pack all the same.
      if (error) {
        // A pace or day-cap refusal rolled nothing back into a local deal:
        // the pack stays on the shelf.
        if (status === 429 || error.code === 'PT429') return { refused: 'slow' };
        return isRefusal(status) ? null : UNANSWERED;
      }
      return Array.isArray(data?.card_ids) ? data : null;
    } catch {
      return UNANSWERED;
    }
  };
  try {
    const first = ask();
    const early = await within(PACK_ROLL_MS, first);
    if (early !== undefined) return early;
    const second = ask();
    const other = (one, two) => one.then((answer) => (answer?.card_ids ? answer : two));
    const late = await within(PACK_ROLL_MS, Promise.race([other(first, second), other(second, first)]));
    return late ?? UNANSWERED;
  } finally {
    waiting = false;
  }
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
