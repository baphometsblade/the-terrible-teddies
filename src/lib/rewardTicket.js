// Clocks shared with supabase/migrations/20261205210000_server_reward_proof.sql.
// A house or practice win cannot be proven from the client, so the server
// only counts one that redeems a ticket it issued, after this long, and the
// client retries once when the server says the fight was still too short.
export const REWARD_FLOOR_MS = 15_000;
export const REWARD_RETRY_MS = 16_000;
export const LADDER_RETRY_MS = 16_000;

// How long a deal waits for the last fight's result to be sent before it.
export const SEND_FIRST_MS = 5000;
// After a skipped arm, how long the fallback ticket waits for that send.
// Longer than SEND_FIRST_MS so a redeem that finishes just after the deal
// still gets its ticket closed by the redeem, not by a new issue; bounded so
// a hung send cannot hold the next fight's report forever.
export const FALLBACK_WAIT_MS = 15_000;

/** Whether `job` is over within `ms`, however it ends. */
export const endsWithin = (job, ms) => Promise.race([
  job.then(() => true, () => true),
  new Promise((resolve) => { setTimeout(resolve, ms, false); }),
]);

// The results the server has not answered for yet: { ticketId, actions, at,
// owner, tries, next }. `owner` is the account the fight was dealt for, `at`
// when the result was first put here, and `next` when it may be sent again
// after `tries` that failed. One that is `paid` has no actions left to send
// and waits for its bonus. houseClient.js writes and sends them. The reading
// is here because this module is on the boot path anyway (the store imports
// packSync), so a sign-in can tell whether there is anything to send before it
// fetches the code that sends it.
export const HOUSE_QUEUE_KEY = 'terrible-teddies-house-reward';
// The server throws a ticket nobody redeemed away after two days, at its next
// nightly prune, so a result older than three has nothing left to be paid by.
// Without an end, one of an account that never came back stayed for good.
const HOUSE_QUEUE_LIFE_MS = 3 * 24 * 60 * 60_000;

export function readHouseQueue() {
  try {
    const rows = JSON.parse(localStorage.getItem(HOUSE_QUEUE_KEY) || '[]');
    if (!Array.isArray(rows)) return [];
    return rows.filter((row) => row?.ticketId && Date.now() - row.at < HOUSE_QUEUE_LIFE_MS);
  } catch {
    return [];
  }
}

/**
 * Whether `uid` may send this result. One queued before results named their
 * account is anyone's to try, except those the server has already told that
 * it is not theirs (`notFor`).
 */
export const maySendResult = (row, uid) => (
  row.owner ? row.owner === uid : !(row.notFor || []).includes(uid)
);

/** Whether a result `uid` may send is waiting on this device. */
export const houseRewardsWaiting = (uid) => readHouseQueue().some((row) => maySendResult(row, uid));

/** Whether a result `uid` may send is still unpaid, so a new ticket would close it. */
export const unpaidHouseRewardsWaiting = (uid) => (
  readHouseQueue().some((row) => maySendResult(row, uid) && !row.paid)
);

export function createRewardSlot() {
  return { current: null, settled: null };
}

/**
 * Ask for a ticket for the fight that just started. The previous fight's
 * settle is awaited first, so Play Again cannot abandon a win that is still
 * being redeemed. One that hangs is not waited out: this fight goes without a
 * ticket, whose issue would have closed the one being redeemed, and the board
 * deals its own. The id lives on this fight, not on the slot, so the next deal
 * cannot overwrite it.
 */
export function armRewardTicket(slot, kind, issue) {
  const previous = slot.settled;
  let id = null;
  const fight = {
    id: `fight-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    ready: null,
    takeId: () => id,
    holdId: (next) => { id = next || null; },
    skipped: false,
    previous: previous || null,
    settled: null,
    accountSent: false,
  };
  fight.ready = (async () => {
    if (previous && !(await endsWithin(previous, SEND_FIRST_MS))) {
      // A fallback ticket issued now would close the one still being redeemed.
      fight.skipped = true;
      return null;
    }
    try {
      const issued = await issue(kind);
      id = issued?.ticket_id ?? null;
      return issued ?? null;
    } catch {
      id = null;
    }
    return null;
  })();
  slot.current = fight;
  slot.settled = null;
  return fight.ready;
}

/**
 * After the verified deal did not land, open a ticket with no locked deal
 * without holding the table. Settlement still waits on `ready`, so a fast
 * finish cannot redeem before the id is known. A skipped arm (the last
 * result still sending) waits until that result is done, then opens the
 * unlocked ticket: issuing sooner would close the ticket being redeemed,
 * and never issuing leaves the locked deal as the latest row, so
 * `sync_battle_result` writes nothing.
 */
export function armFallbackTicket(slot, issue) {
  const fight = slot.current;
  if (!fight) return Promise.resolve(null);
  const prior = fight.ready;
  fight.ready = (async () => {
    await prior.catch(() => {});
    if (fight.skipped) {
      const previous = fight.previous;
      if (previous && !(await endsWithin(Promise.resolve(previous), FALLBACK_WAIT_MS))) {
        return null;
      }
    }
    if (fight.takeId()) return prior;
    try {
      const issued = await issue();
      if (issued?.ticket_id) fight.holdId(issued.ticket_id);
      return issued ?? null;
    } catch {
      return null;
    }
  })();
  return fight.ready;
}

/**
 * Redeem the ticket for the fight currently dealt, once. A second call (the
 * result and an unmount) returns the same job. The issue is awaited, so a
 * fast win still has an id.
 */
export function settleRewardTicket(slot, won, syncWin, closeTicket) {
  const fight = slot.current;
  if (!fight) return Promise.resolve(null);
  if (fight.settled) return fight.settled;
  const job = (async () => {
    await fight.ready.catch(() => {});
    const id = fight.takeId();
    if (!id) return null;
    return won ? syncWin(id) : closeTicket(id);
  })();
  fight.settled = job;
  slot.settled = job;
  return job;
}
