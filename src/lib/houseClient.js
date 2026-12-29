// Issue and redeem a house, practice, nightly, or ladder reward without
// blocking the table. A result waits on this device, under the account that
// fought it, from before it is sent until the server has answered: a missing
// session, a down function, or a ticket still inside the floor is asked again
// later. The server pays once. A ladder fight that never locked a deal does
// not come through here: the board falls back to the attested report.

import { supabase } from '@/utils/supabaseClient';
import {
  endsWithin, HOUSE_QUEUE_KEY, houseRewardsWaiting, maySendResult, readHouseQueue,
  REWARD_RETRY_MS, SEND_FIRST_MS, unpaidHouseRewardsWaiting,
} from '@/lib/rewardTicket';
import { claimVerifiedFightBonus } from '@/lib/coinGrantClient';
import { sessionIsFor } from '@/lib/gemCharge';
import { closeRewardTicket, issueRewardTicket } from '@/lib/packSync';
import { LEGACY_WAVE } from '@/data/legacyWave';
import { nightAsPosted } from '@/lib/dailyFight';
import { HOUSE_ENGINES } from '@/lib/houseEngine';

// How many waiting results each account keeps on this device.
const QUEUE_MAX = 4;
// The wait doubles with every send that fails, up to this. The first is just
// past the server's floor, for a fight that was over too soon to be paid.
const RETRY_MAX_MS = 60 * 60_000;
const retryWait = (tries) => Math.min(REWARD_RETRY_MS * 2 ** (tries - 1), RETRY_MAX_MS);

// How long the board waits for its deal. It is an empty table until then.
export const DEAL_WAIT_MS = 8000;
// How long a fallback ticket waits for a late deal or an unpaid verified
// result. Unbounded waits hung the next fight's report; issuing sooner lets
// the late invoke close the fallback as a loss.
export const FALLBACK_CLOSE_MS = 15_000;

let inflight = null;
// House deals the board stopped waiting for, or did not play. The invoke can lock a
// ticket after that; leaving it open makes the fallback fight's result a
// no-op on the account (sync_battle_result skips while the latest ticket
// holds a locked deal).
let lateDeals = [];

const lockedDeal = (ticket) => Boolean(ticket?.deal?.opponent_ids);

// Says whether the browser took it. Private mode and a full disk refuse.
function writeQueue(rows) {
  try {
    if (rows.length === 0) localStorage.removeItem(HOUSE_QUEUE_KEY);
    else localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify(rows));
    return true;
  } catch {
    return false;
  }
}

// Change the row of one ticket, or drop it with a change that answers null. A
// row that has gone stays gone: another send may have settled it meanwhile.
function editRow(ticketId, change) {
  const queue = readHouseQueue();
  if (!queue.some((row) => row.ticketId === ticketId)) return false;
  return writeQueue(queue.map((row) => (row.ticketId === ticketId ? change(row) : row)).filter(Boolean));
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
 * players here can have the same starter deck. No answer is not kept, nor is a
 * refusal ({ ok: false, reason }), and the next board asks again.
 *
 * A new ticket closes the account's last one on the server, unpaid if nobody
 * has redeemed it, so a result still waiting is sent first. If that fails too
 * the fight is dealt all the same. If it hangs there is no ticket this time:
 * the board deals its own fight, and the result can still be paid. Nor does
 * the board wait past DEAL_WAIT_MS for a deal, unless it is a brawl's: one
 * that comes late is locked to its match, and what the board dealt itself
 * meanwhile would not count. A late house deal is kept so the fallback
 * ticket can close it.
 */
export function requestVerifiedHouseDeal(input, forUserId = null) {
  const key = JSON.stringify([forUserId, input || {}]);
  if (inflight && inflight.key === key && !inflight.consumed) return inflight.promise;
  const asked = { key, consumed: false, promise: null };
  inflight = asked;
  asked.promise = (async () => {
    if (houseRewardsWaiting(forUserId)) {
      const sent = await endsWithin(flushHouseRewards({ force: true }), SEND_FIRST_MS);
      // Another board has asked meanwhile, and this one has gone. Its ticket
      // would close the one being played.
      if (!sent || inflight !== asked) return null;
    }
    // `waves` tells the server which card waves this page can draw, and
    // `engines` which versions of the table it can play (houseEngine.js).
    const deal = invoke({ op: 'issue', waves: [LEGACY_WAVE], engines: HOUSE_ENGINES, ...input }, forUserId);
    // A server older than this page can deal tonight's fight on a table where the
    // night plays another way than the poster just said. The board then deals its own.
    if (input?.kind === 'ladder' || (await endsWithin(deal, DEAL_WAIT_MS) && nightAsPosted((await deal)?.deal))) return deal;
    lateDeals.push({ forUserId, promise: deal });
    return null;
  })().catch(() => null).then((deal) => {
    if (!deal?.ticket_id && inflight === asked) inflight = null;
    return deal;
  });
  return asked.promise;
}

export function consumeHouseDeal() {
  if (inflight) inflight.consumed = true;
}

/** Drop late deals the board will never close. Tests use this after a hang. */
export function dropLateHouseDeal() {
  lateDeals = [];
}

async function closeIssued(ticket, forUserId) {
  if (ticket?.ticket_id) await closeRewardTicket(ticket.ticket_id, forUserId);
}

/**
 * Close every house deal that arrived after the board gave up waiting.
 * The fallback fight is not that deal, so those tickets must not stay the
 * latest locked row. Issuing a fallback ticket while the original invoke is
 * still in flight lets that invoke close the fallback as a loss and lock a
 * newer deal on top, so this waits; the wait is bounded, and a hang past it
 * leaves the late deal on the list for the next try.
 */
export async function closeLateHouseDeals(forUserId = null) {
  const pending = [];
  lateDeals = lateDeals.filter((row) => {
    if (forUserId && row.forUserId && row.forUserId !== forUserId) return true;
    pending.push(row);
    return false;
  });
  for (const row of pending) {
    const arrived = await endsWithin(row.promise.catch(() => null), FALLBACK_CLOSE_MS);
    if (!arrived) {
      lateDeals.push(row);
      continue;
    }
    const issued = await row.promise.catch(() => null);
    await closeIssued(issued, forUserId);
  }
}

// Each try is a replay on the server, and the usual reason to wait is that the
// last fight was over inside the floor, so the tries are spaced out.
async function waitForUnpaidHouseRewards(forUserId) {
  const started = Date.now();
  let wait = 500;
  while (unpaidHouseRewardsWaiting(forUserId)) {
    const remaining = FALLBACK_CLOSE_MS - (Date.now() - started);
    if (remaining <= 0) return false;
    const finished = await endsWithin(flushHouseRewards({ force: true }), remaining);
    if (!finished) return false;
    if (!unpaidHouseRewardsWaiting(forUserId)) return true;
    if (Date.now() - started >= FALLBACK_CLOSE_MS) return false;
    const pause = wait;
    await new Promise((resolve) => { setTimeout(resolve, pause); });
    wait = Math.min(wait * 2, 4000);
  }
  return true;
}

async function openUnlockedTicket(kind, forUserId) {
  let ticket = await issueRewardTicket(kind, forUserId);
  // issue_reward_ticket hands back an open ticket from the last 15 seconds,
  // including a locked deal this board never played.
  if (lockedDeal(ticket) && ticket.ticket_id) {
    await closeRewardTicket(ticket.ticket_id, forUserId);
    ticket = await issueRewardTicket(kind, forUserId);
  }
  return ticket?.ticket_id && !lockedDeal(ticket) ? ticket : null;
}

/**
 * A ticket with no locked deal, so a fight the board dealt itself can still
 * be counted. The verified path is skipped when the function is down, the
 * deal is late, or the cards on the deal are unknown here; without a newer
 * unlocked ticket the previous locked deal stays the latest row and
 * sync_battle_result writes nothing. A win on this ticket is a pack-win
 * (`record_pack_win`); the player's wins, streak and coins still go through
 * `sync_battle_result`, which now sees an unlocked latest row.
 *
 * An unpaid verified result is sent first. Issuing while that ticket is
 * still open would close it as a loss. If that send is still hanging when
 * the wait ends, no ticket is opened this time: the report stays on the
 * device.
 */
export async function issueFallbackHouseTicket(kind, forUserId = null) {
  await closeLateHouseDeals(forUserId);
  if (lateDeals.some((row) => !forUserId || !row.forUserId || row.forUserId === forUserId)) {
    return null;
  }
  if (!(await waitForUnpaidHouseRewards(forUserId))) return null;
  return openUnlockedTicket(kind, forUserId);
}

function remember(ticketId, actions, owner) {
  if (!Array.isArray(actions) || actions.length === 0) return;
  const queue = readHouseQueue();
  const before = queue.find((row) => row.ticketId === ticketId);
  const rows = queue.filter((row) => row !== before);
  // The cap is each account's own, and its oldest goes first, so one player's
  // results never push out what another has waiting here.
  const theirs = rows.filter((row) => (row.owner ?? null) === owner);
  const over = theirs.slice(0, Math.max(0, theirs.length + 1 - QUEUE_MAX));
  writeQueue([
    ...rows.filter((row) => !over.includes(row)),
    // `at` stays the first time, since the three days are counted from it.
    { ticketId, actions, at: before?.at ?? Date.now(), owner },
  ]);
}

// Try a row again after its wait. One the browser would not write to is left
// for the next sign-in, deal or hidden tab: its wait could not grow.
function retryLater(ticketId) {
  let wait = 0;
  const noted = editRow(ticketId, (row) => {
    const tries = (row.tries || 0) + 1;
    wait = retryWait(tries);
    return { ...row, tries, next: Date.now() + wait };
  });
  if (noted) setTimeout(() => { flushHouseRewards().catch(() => {}); }, wait);
}

/**
 * Ask the server to replay this ticket, for `forUserId`, the account it was
 * issued to. Returns the receipt, or null when the call could not be made.
 *
 * The result is put away before it is sent, so a page closed with the request
 * still out leaves it for the next one, and goes when the server has answered.
 * It may then be sent twice. The server pays a ticket once, under a lock, and
 * answers the second with the receipt of the first.
 */
export async function verifyHouseResult(ticketId, actions, forUserId = null) {
  if (!ticketId) return null;
  remember(ticketId, actions, forUserId);
  return sendResult({ ticketId, actions, owner: forUserId }, forUserId);
}

// `forUserId` is who the row is sent for: its owner, or for one that names
// nobody the account that is trying it.
async function sendResult({ ticketId, actions, owner }, forUserId) {
  let data = null;
  try {
    data = await invoke({ op: 'verify', ticket_id: ticketId, actions }, forUserId);
  } catch {
    data = null;
  }
  // Not answered, or the fight was over inside the floor: asked again after a
  // wait, and before the next deal.
  if (!data || data.reason === 'early' || data.reason === 'slow') {
    retryLater(ticketId);
    return data;
  }
  // The server has no such ticket for the account that asked. For a result
  // that does not say whose it is, that settles only that it is not theirs, so
  // it stays for the one that earned it.
  if (data.reason === 'missing' && !owner) {
    editRow(ticketId, (row) => ({ ...row, notFor: [...(row.notFor || []), forUserId] }));
    return data;
  }
  // A loss receipt has no reason and still paid the consolation, so it has a
  // bonus to ask for too.
  if (!data.reason || data.reason === 'capped') {
    editRow(ticketId, ({ at }) => ({ ticketId, at, owner: forUserId, paid: true }));
    askForBonus(ticketId, forUserId);
  } else {
    editRow(ticketId, () => null);
  }
  return data;
}

// The replay paid the base. The doubler and the night scale, if either is
// due, are a second grant that ignores any amount this client would name. The
// row stays until this is answered, and only this is asked again. Not waited
// for: no deal depends on it, since a paid ticket is not closed by the next.
function askForBonus(ticketId, forUserId) {
  claimVerifiedFightBonus(ticketId, forUserId).then((grant) => {
    if (grant) editRow(ticketId, () => null);
    else retryLater(ticketId);
  });
}

/**
 * Send what is waiting for the account signed in here, and only that: another
 * account's results stay for its own next sign-in. Called after the retry
 * wait, before a deal, as the page hides, and at each sign-in
 * (useHouseRewards).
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
  // For the account this started with, all of them: the session can change
  // between two, and the rest then stay (invoke).
  for (const row of due) {
    if (row.paid) askForBonus(row.ticketId, row.owner ?? uid);
    else await sendResult(row, row.owner ?? uid);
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
