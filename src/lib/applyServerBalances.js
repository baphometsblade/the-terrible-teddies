import { useGameStore, serverCreditAt } from '@/stores/gameStore';
import { fetchServerGemBalance } from '@/utils/supabaseClient';
import { rehydrateSave } from '@/lib/saveBinding';
import { owedLine } from '@/hooks/settlePendingPurchase';

/**
 * What the server says the account holds (gems bought, the party door's purse),
 * put onto this device's save.
 *
 * The store persists the whole save under one key on every write, so a write
 * from a tab holding an older snapshot overwrites everything another tab did.
 * A player cannot make that write by hand without first returning to the tab
 * (useRehydrateOnFocus re-reads the save then), but a network reply makes it
 * with nobody there: App asks for the balance when the cloud save settles, the
 * player moves to their other tab while the request is out, and the reply
 * lands in the tab that went to the background. Its store still holds the
 * snapshot from before, and crediting the gems wrote that snapshot over the
 * save the other tab had just made. The cloud save then re-read that storage
 * for its next decision, found the account's newer save in this device's
 * lineage, and sent the older one over it: earned progress, or a paid Premium
 * Pass, gone with no backup and no notice.
 *
 * So both reads the server answers are applied the same way: re-read the save
 * first (skipped when storage holds this tab's own, see rehydrateSave), then
 * credit. Nothing is lost by skipping the write while hidden instead, but it
 * would delay a paid credit until the next decision, which can be a long way
 * off (the cloud save answers 'recent' inside RECHECK_MIN_MS).
 *
 * Any other write a late reply makes to the store has the same exposure and
 * should go through here, or call rehydrateSave first.
 */

/**
 * Credit a gem balance read for `uid` (see reconcileServerGems: only the rise
 * above the save's mark is credited, and a balance read for an account the
 * save no longer belongs to is dropped).
 *
 * Re-reading the save first makes it newer than the balance in hand, and that
 * has a cost of its own. The mark is the balance the save last agreed with the
 * server, and the reconcile reads any gap to it as news: a balance below the
 * mark is a reversal and takes gems away, one above it a purchase and adds
 * them. A balance read before the other tab credited the same purchase is
 * below the mark that tab has since saved, and one read before a spend (the
 * Shop's shortcuts move the mark down with the gems) is above it. So a caller
 * that read the balance passes `markAtRead`, the mark as it stood before it
 * asked, and a reply is dropped when the mark has moved since: it is out of
 * date, and the next check reads afresh. Late is the only way that can fail.
 * Without `markAtRead` the balance is trusted as it stands.
 *
 * @param {string} uid the account the balance was read for
 * @param {number} balance
 * @param {number} [markAtRead] the save's lastSyncedServerGems before the read began
 * @returns {{ credited: number, owed: string | null }} the gems this call
 *   added (the rise of the save's mark, 0 when nothing was due), and when part
 *   of them paid gems owed after a reversed payment, the sentence saying so
 *   (owedLine) for whatever announces the credit.
 */
export function applyServerGems(uid, balance, markAtRead) {
  if (typeof balance !== 'number' || Number.isNaN(balance)) return { credited: 0, owed: null };
  rehydrateSave();
  const before = useGameStore.getState().lastSyncedServerGems;
  if (markAtRead !== undefined && before !== markAtRead) return { credited: 0, owed: null };
  useGameStore.getState().reconcileServerGems(balance, uid);
  const after = useGameStore.getState();
  const credited = Math.max(0, after.lastSyncedServerGems - before);
  if (credited === 0) return { credited: 0, owed: null };
  return { credited, owed: owedLine(credited, serverCreditAt(balance), after.gemDebt) };
}

/**
 * Read the account's gem balance and credit it (applyServerGems), taking the
 * save's mark before the request goes out so that a reply the save has moved
 * past is dropped rather than read as a refund or a purchase.
 *
 * @param {string} uid
 * @returns {Promise<{ credited: number, owed: string | null } | null>} what
 *   applyServerGems answers, or null when the balance could not be read (the
 *   account has no row yet, or the request failed).
 */
export async function fetchAndApplyServerGems(uid) {
  const markAtRead = useGameStore.getState().lastSyncedServerGems;
  const balance = await fetchServerGemBalance(uid);
  if (balance === null) return null;
  return applyServerGems(uid, balance, markAtRead);
}

/**
 * Credit the party door's purse read for `uid` (see reconcilePartyDoor: only a
 * rise, in whole doors, is credited, so a purse read before another tab's
 * credit cannot take anything back and needs no mark).
 *
 * @param {string} uid
 * @param {number} purse
 */
export function applyPartyDoor(uid, purse) {
  rehydrateSave();
  useGameStore.getState().reconcilePartyDoor(purse, uid);
}
