// One house fight's account report: remember it, send it, and treat it as
// delivered only when this send's books moved. sync_battle_result still
// returns void and still answers success when it wrote nothing (a locked
// deal still latest, a brake, a silent drop), so the confirmation is the
// rise that write makes on the snapshot taken immediately before the send.
// A verified fight's ranking report is a no-op on purpose: the replay is
// the writer, and this path does not wait on total_battles.

import { fetchPlayerProfile, syncBattleResult } from '@/utils/supabaseClient';
import {
  clearPendingBattleSync, markPendingAttempt, pendingReportCleared, readPendingBattleSyncs, rememberPendingBattleSync,
} from '@/lib/pendingBattleSync';

const inflight = new Set();
let flushJob = null;

const intOrNull = (value) => (Number.isInteger(value) ? value : null);

const clampStat = (value) => Math.min(10000, Math.max(0, Number(value) || 0));

export const booksOf = (profile) => {
  const battles = intOrNull(profile?.total_battles);
  if (battles == null) return null;
  return {
    battles,
    wins: intOrNull(profile.total_wins),
    losses: intOrNull(profile.total_losses),
    damage: intOrNull(profile.total_damage_dealt),
    healing: intOrNull(profile.total_healing_done),
  };
};

export async function snapshotBooks(owner) {
  try {
    return booksOf(await fetchPlayerProfile(owner || null));
  } catch {
    return null;
  }
}

export async function snapshotBattles(owner) {
  const books = await snapshotBooks(owner);
  return books ? books.battles : null;
}

/** True when `after` is the books `row` would leave from `before`. */
export function booksMatchReport(before, after, row) {
  if (!before || !after || after.battles !== before.battles + 1) return false;
  if (before.wins != null && after.wins != null) {
    if (row.won && after.wins !== before.wins + 1) return false;
    if (!row.won && before.losses != null && after.losses != null && after.losses !== before.losses + 1) {
      return false;
    }
  }
  if (before.damage != null && after.damage != null) {
    if (after.damage !== before.damage + clampStat(row.damageDealt)) return false;
  }
  if (before.healing != null && after.healing != null) {
    if (after.healing !== before.healing + clampStat(row.healingDone)) return false;
  }
  return true;
}

/**
 * Send one remembered report. Clears it only when the write is confirmed
 * against the books snapshotted immediately before this send. A verified
 * fight's ranking call is a no-op: it is cleared once the RPC returns
 * without error, and only while that call is still a no-op.
 */
export async function deliverPendingReport(row, { ticketReady = true } = {}) {
  if (!row?.fightId) return false;
  if (inflight.has(row.fightId)) return false;
  inflight.add(row.fightId);
  try {
    return await deliverPendingReportNow(row, { ticketReady });
  } finally {
    inflight.delete(row.fightId);
  }
}

async function deliverPendingReportNow(row, { ticketReady = true } = {}) {
  // Recovery reads the device, not the caller's copy. A reload between the
  // write and the ack leaves attempted and sentBooks on the stored row.
  const stored = readPendingBattleSyncs().find((held) => held.fightId === row.fightId);
  // Another delivery already confirmed and cleared this fight. The caller
  // may still hold the copy from before the ticket wait. A row the store
  // never kept is not that case: send it from the copy in hand.
  if (!stored && pendingReportCleared(row.fightId)) return true;
  if (stored) row = stored;
  const owner = row.owner;

  if (!row.verified && row.attempted && row.sentBooks) {
    const now = await snapshotBooks(owner);
    if (now == null) return false;
    if (booksMatchReport(row.sentBooks, now, row)) {
      clearPendingBattleSync(row.fightId);
      return true;
    }
    // More than one counted fight since the send: this write may already
    // be among them. Do not send again, and do not ack a foreign rise.
    if (now.battles > row.sentBooks.battles + 1) return false;
  }

  if (!row.verified) {
    const before = await snapshotBooks(owner);
    if (!before) return false;
    // Written before the RPC. sync_battle_result is not idempotent, so a
    // reload after it succeeds has to find this snapshot and not send again.
    const marked = markPendingAttempt(row.fightId, before);
    // A stored row has to keep the snapshot before the RPC. A row the store
    // never kept is sent from memory: there is nothing for a reload to resend.
    if (!marked?.sentBooks && readPendingBattleSyncs().some((held) => held.fightId === row.fightId)) {
      return false;
    }
    let sent = null;
    try {
      sent = await syncBattleResult(
        row.won, row.damageDealt, row.healingDone, row.coinsEarned, owner,
      );
    } catch {
      sent = null;
    }
    if (!sent) return false;
    const after = await snapshotBooks(owner);
    if (booksMatchReport(before, after, row)) {
      clearPendingBattleSync(row.fightId);
      return true;
    }
    return false;
  }

  let sent = null;
  try {
    sent = await syncBattleResult(
      row.won, row.damageDealt, row.healingDone, row.coinsEarned, owner,
    );
  } catch {
    sent = null;
  }
  if (!sent) return false;
  if (!ticketReady) return false;
  clearPendingBattleSync(row.fightId);
  return true;
}

/** Remember a finished fight, then try to deliver it. */
export async function reportAccountFight(row, waitForTicket) {
  // Remember first, before any await, so a tab that dies during the ticket
  // wait still has the report. A snapshot taken at the deal is reused.
  const held = rememberPendingBattleSync({
    ...row,
    battlesBefore: row.verified ? null : (Number.isInteger(row.battlesBefore) ? row.battlesBefore : null),
  });
  if (!held) return false;
  let ticketReady = true;
  if (typeof waitForTicket === 'function') {
    const ready = await waitForTicket();
    ticketReady = Boolean(ready) || held.verified;
  }
  return deliverPendingReport(held, { ticketReady, retry: false });
}

/**
 * Send every waiting report for this account. Verified ranking calls go
 * first, while the latest ticket can still hold a locked deal. `openTicket`
 * then runs for a board-dealt report that still needs an unlocked latest row.
 */
export async function flushPendingReports(owner, { openTicket } = {}) {
  if (!owner) return;
  if (flushJob) await flushJob.catch(() => {});
  const job = (async () => {
    const rows = readPendingBattleSyncs().filter((row) => row.owner === owner);
    if (!rows.length) return;
    for (const row of rows.filter((held) => held.verified)) {
      const latest = readPendingBattleSyncs().find((held) => held.fightId === row.fightId);
      if (!latest) continue;
      await deliverPendingReport(latest, { ticketReady: true, retry: true });
    }
    const board = readPendingBattleSyncs().filter((row) => row.owner === owner && !row.verified);
    if (!board.length) return;
    let ticketReady = true;
    if (typeof openTicket === 'function') {
      try {
        const opened = await openTicket();
        ticketReady = Boolean(opened);
      } catch {
        return;
      }
    }
    if (!ticketReady) return;
    for (const row of board) {
      const latest = readPendingBattleSyncs().find((held) => held.fightId === row.fightId);
      if (!latest) continue;
      await deliverPendingReport(latest, { ticketReady: true, retry: true });
    }
  })();
  flushJob = job;
  try {
    await job;
  } finally {
    if (flushJob === job) flushJob = null;
  }
}
