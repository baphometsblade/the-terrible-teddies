// Issue and redeem a house, practice, nightly, or ladder reward without
// blocking the table. A missing session, a down function, or a ticket that
// is still inside the floor queues one retry. The server pays once. A
// ladder fight that never locked a deal does not come through here: the
// board falls back to the attested report.

import { supabase } from '@/utils/supabaseClient';
import { REWARD_RETRY_MS } from '@/lib/rewardTicket';
import { claimVerifiedFightBonus } from '@/lib/coinGrantClient';

const QUEUE_KEY = 'terrible-teddies-house-reward';
const QUEUE_MAX = 4;

let inflight = null;

function readQueue() {
  try {
    const parsed = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(rows) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(rows.slice(-QUEUE_MAX)));
  } catch {
    /* private mode: the retry stays in this call */
  }
}

async function invoke(body) {
  if (!supabase?.auth?.getSession || !supabase?.functions?.invoke) return null;
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData?.session) return null;
  const { data, error } = await supabase.functions.invoke('verify-house-reward', { body });
  if (error || !data) return null;
  return data;
}

export function requestVerifiedHouseDeal(input) {
  const key = JSON.stringify(input || {});
  if (inflight && inflight.key === key && !inflight.consumed) return inflight.promise;
  const promise = invoke({ op: 'issue', ...input }).catch(() => null);
  inflight = { key, consumed: false, promise };
  return promise;
}

export function consumeHouseDeal() {
  if (inflight) inflight.consumed = true;
}

function remember(ticketId, actions) {
  if (!ticketId || !Array.isArray(actions) || actions.length === 0) return;
  const rows = readQueue().filter((row) => row.ticketId !== ticketId);
  rows.push({ ticketId, actions, at: Date.now() });
  writeQueue(rows);
  setTimeout(() => { flushHouseRewards().catch(() => {}); }, REWARD_RETRY_MS);
}

/**
 * Ask the server to replay this ticket. Returns the receipt, or null when
 * the call could not be made. An early ticket is queued and tried once
 * after the floor, off the path that deals the next fight.
 */
export async function verifyHouseResult(ticketId, actions) {
  if (!ticketId) return null;
  let data = null;
  try {
    data = await invoke({ op: 'verify', ticket_id: ticketId, actions });
  } catch {
    data = null;
  }
  if (!data || data.reason === 'early' || data.reason === 'slow') {
    remember(ticketId, actions);
    return data;
  }
  const rows = readQueue().filter((row) => row.ticketId !== ticketId);
  writeQueue(rows);
  // The replay paid the base. The doubler and the night scale, if either is
  // due, are a second grant that ignores any amount this client would name.
  // A loss receipt has no reason and still paid the consolation, so it asks too.
  if (!data.reason || data.reason === 'capped') {
    claimVerifiedFightBonus(ticketId).catch(() => {});
  }
  return data;
}

export async function flushHouseRewards({ force = false } = {}) {
  const due = readQueue().filter((row) => force || Date.now() - row.at >= REWARD_RETRY_MS);
  for (const row of due) {
    await verifyHouseResult(row.ticketId, row.actions);
  }
}

function bindHideFlush() {
  if (typeof window === 'undefined' || bindHideFlush.done) return;
  bindHideFlush.done = true;
  const kick = () => { flushHouseRewards({ force: true }).catch(() => {}); };
  window.addEventListener('pagehide', kick);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') kick();
  });
}
bindHideFlush.done = false;
bindHideFlush();
