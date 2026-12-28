// One house fight's account report: remember it, send it, and treat it as
// delivered only when the server's books moved. sync_battle_result still
// returns void and still answers success when it wrote nothing (a locked
// deal still latest, a brake, a silent drop), so the confirmation is the
// rise in players.total_battles, which that write and the verified replay
// both make. A verified fight's ranking report is a no-op on purpose: the
// replay is the writer, and this path does not wait on total_battles.

import { fetchPlayerProfile, syncBattleResult } from '@/utils/supabaseClient';
import {
  clearPendingBattleSync, readPendingBattleSyncs, rememberPendingBattleSync,
} from '@/lib/pendingBattleSync';

const inflight = new Set();
let flushJob = null;

const battlesOf = (profile) => (
  Number.isInteger(profile?.total_battles) ? profile.total_battles : null
);

export async function snapshotBattles(owner) {
  if (!owner) return null;
  try {
    return battlesOf(await fetchPlayerProfile(owner));
  } catch {
    return null;
  }
}

async function battlesRose(owner, before) {
  if (before == null) return null;
  const now = await snapshotBattles(owner);
  if (now == null) return null;
  return now > before;
}

/**
 * Send one remembered report. Clears it only when the write is confirmed,
 * or when the books cannot be read and this fight already held an unlocked
 * ticket (the locked-deal no-op cannot happen then). A verified fight's
 * ranking call is a no-op: it is cleared once the RPC returns without error.
 */
export async function deliverPendingReport(row, { ticketReady = true, retry = false } = {}) {
  if (!row?.fightId) return false;
  if (inflight.has(row.fightId)) return false;
  inflight.add(row.fightId);
  try {
    return await deliverPendingReportNow(row, { ticketReady, retry });
  } finally {
    inflight.delete(row.fightId);
  }
}

async function deliverPendingReportNow(row, { ticketReady = true, retry = false } = {}) {
  const owner = row.owner;
  // A retry asks the books first, so a write whose ack was lost is not sent
  // again. The first send goes out at once: the board's result path used to
  // call the RPC in the same turn, and a level sync follows it.
  if (retry && !row.verified && row.battlesBefore != null) {
    const already = await battlesRose(owner, row.battlesBefore);
    if (already) {
      clearPendingBattleSync(row.fightId);
      return true;
    }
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
  if (row.verified) {
    clearPendingBattleSync(row.fightId);
    return true;
  }
  if (row.battlesBefore != null) {
    const wrote = await battlesRose(owner, row.battlesBefore);
    if (wrote) {
      clearPendingBattleSync(row.fightId);
      return true;
    }
    return false;
  }
  // The books could not be read. An unlocked ticket is the remaining proof
  // that a successful RPC was allowed to write.
  if (ticketReady) {
    clearPendingBattleSync(row.fightId);
    return true;
  }
  return false;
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
  if (typeof waitForTicket === 'function') {
    const ready = await waitForTicket();
    if (!ready && !held.verified) return false;
  }
  return deliverPendingReport(held, { ticketReady: true, retry: false });
}

/**
 * Send every waiting report for this account. `openTicket` runs first when
 * a board-dealt report still needs an unlocked latest row.
 */
export async function flushPendingReports(owner, { openTicket } = {}) {
  if (flushJob) await flushJob.catch(() => {});
  const job = (async () => {
    const rows = readPendingBattleSyncs().filter((row) => (
      !row.owner || !owner || row.owner === owner
    ));
    if (!rows.length) return;
    if (typeof openTicket === 'function' && rows.some((row) => !row.verified)) {
      try {
        await openTicket();
      } catch {
        return;
      }
    }
    for (const row of rows) {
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
