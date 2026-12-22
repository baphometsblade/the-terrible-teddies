// Issue and redeem a house, practice, nightly, or ladder reward without
// blocking the table. A missing session, a down function, or a ticket that
// is still inside the floor queues one retry, under the account that fought
// it. The server pays once. A ladder fight that never locked a deal does not
// come through here: the board falls back to the attested report.

import { supabase } from '@/utils/supabaseClient';
import { HOUSE_QUEUE_KEY, maySendResult, readHouseQueue, REWARD_RETRY_MS } from '@/lib/rewardTicket';
import { claimVerifiedFightBonus } from '@/lib/coinGrantClient';
import { sessionIsFor } from '@/lib/gemCharge';

// How many waiting results each account keeps on this device.
const QUEUE_MAX = 4;
// The wait doubles with every send that fails, up to this. The first is just
// past the server's floor, for a fight that was over too soon to be paid.
const RETRY_MAX_MS = 60 * 60_000;
const retryWait = (tries) => Math.min(REWARD_RETRY_MS * 2 ** (tries - 1), RETRY_MAX_MS);

let inflight = null;

function writeQueue(rows) {
  try {
    if (rows.length === 0) localStorage.removeItem(HOUSE_QUEUE_KEY);
    else localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify(rows));
  } catch {
    /* private mode: the retry stays in this call */
  }
}

async function currentSession() {
  if (!supabase?.auth?.getSession || !supabase?.functions?.invoke) return null;
  const { data } = await supabase.auth.getSession();
  return data?.session ?? null;
}

// A ticket is one account's, and the server has no such ticket for anyone
// else. So nothing goes out under another account's session (sessionIsFor).
async function invoke(body, forUserId) {
  if (!sessionIsFor(await currentSession(), forUserId)) return null;
  const { data, error } = await supabase.functions.invoke('verify-house-reward', { body });
  if (error || !data) return null;
  return data;
}

/**
 * Ask for a server-dealt fight for `forUserId`, the account whose deck is
 * being played. The answer is kept until a board takes it (consumeHouseDeal),
 * so a remount gets the same one, but only for the account that asked: two
 * players here can have the same starter deck.
 */
export function requestVerifiedHouseDeal(input, forUserId = null) {
  const key = JSON.stringify([forUserId, input || {}]);
  if (inflight && inflight.key === key && !inflight.consumed) return inflight.promise;
  const promise = invoke({ op: 'issue', ...input }, forUserId).catch(() => null);
  inflight = { key, consumed: false, promise };
  return promise;
}

export function consumeHouseDeal() {
  if (inflight) inflight.consumed = true;
}

function remember(ticketId, actions, owner) {
  if (!ticketId || !Array.isArray(actions) || actions.length === 0) return;
  const queue = readHouseQueue();
  const before = queue.find((row) => row.ticketId === ticketId);
  const rows = queue.filter((row) => row !== before);
  // The cap is each account's own, and its oldest goes first, so one player's
  // results never push out what another has waiting here.
  const theirs = rows.filter((row) => (row.owner ?? null) === owner);
  const over = theirs.slice(0, Math.max(0, theirs.length + 1 - QUEUE_MAX));
  const tries = (before?.tries || 0) + 1;
  const wait = retryWait(tries);
  writeQueue([
    ...rows.filter((row) => !over.includes(row)),
    // `at` stays the first time, since the three days are counted from it.
    { ...before, ticketId, actions, at: before?.at ?? Date.now(), owner, tries, next: Date.now() + wait },
  ]);
  setTimeout(() => { flushHouseRewards().catch(() => {}); }, wait);
}

/**
 * Ask the server to replay this ticket, for `forUserId`, the account it was
 * issued to. Returns the receipt, or null when the call could not be made. An
 * early ticket is queued and tried once after the floor, off the path that
 * deals the next fight.
 */
export async function verifyHouseResult(ticketId, actions, forUserId = null) {
  if (!ticketId) return null;
  let data = null;
  try {
    data = await invoke({ op: 'verify', ticket_id: ticketId, actions }, forUserId);
  } catch {
    data = null;
  }
  if (!data || data.reason === 'early' || data.reason === 'slow') {
    remember(ticketId, actions, forUserId);
    return data;
  }
  // The server has no such ticket for the account that asked. For a result
  // that does not say whose it is, that settles only that it is not theirs
  // (flushHouseRewards notes it), so it stays for the one that earned it.
  if (data.reason === 'missing' && !forUserId) return data;
  writeQueue(readHouseQueue().filter((row) => row.ticketId !== ticketId));
  // The replay paid the base. The doubler and the night scale, if either is
  // due, are a second grant that ignores any amount this client would name.
  // A loss receipt has no reason and still paid the consolation, so it asks too.
  if (!data.reason || data.reason === 'capped') {
    claimVerifiedFightBonus(ticketId).catch(() => {});
  }
  return data;
}

/**
 * Send what is waiting for the account signed in here, and only that: another
 * account's results stay for its own next sign-in. Called after the retry
 * wait, as the page hides, and at each sign-in (useHouseRewards).
 */
export async function flushHouseRewards({ force = false } = {}) {
  const session = await currentSession();
  if (!session) return;
  const uid = session.user?.id;
  const queue = readHouseQueue();
  // What has expired is not read back, so it goes here.
  writeQueue(queue);
  const due = queue.filter((row) => maySendResult(row, uid)
    && (force || Date.now() >= (row.next ?? row.at + REWARD_RETRY_MS)));
  for (const row of due) {
    const receipt = await verifyHouseResult(row.ticketId, row.actions, row.owner ?? null);
    if (receipt?.reason === 'missing' && !row.owner) {
      writeQueue(readHouseQueue().map((kept) => (kept.ticketId === row.ticketId
        ? { ...kept, notFor: [...(kept.notFor || []), uid] }
        : kept)));
    }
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
