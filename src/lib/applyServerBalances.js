import { useGameStore, serverCreditAt } from '@/stores/gameStore';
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
 * @param {string} uid the account the balance was read for
 * @param {number} balance
 * @returns {{ credited: number, owed: string | null }} the gems this call
 *   added (the rise of the save's mark, 0 when nothing was due), and when part
 *   of them paid gems owed after a reversed payment, the sentence saying so
 *   (owedLine) for whatever announces the credit.
 */
export function applyServerGems(uid, balance) {
  if (typeof balance !== 'number' || Number.isNaN(balance)) return { credited: 0, owed: null };
  rehydrateSave();
  const before = useGameStore.getState().lastSyncedServerGems;
  useGameStore.getState().reconcileServerGems(balance, uid);
  const after = useGameStore.getState();
  const credited = Math.max(0, after.lastSyncedServerGems - before);
  if (credited === 0) return { credited: 0, owed: null };
  return { credited, owed: owedLine(credited, serverCreditAt(balance), after.gemDebt) };
}

/**
 * Credit the party door's purse read for `uid` (see reconcilePartyDoor: only a
 * rise, in whole doors, is credited).
 *
 * @param {string} uid
 * @param {number} purse
 */
export function applyPartyDoor(uid, purse) {
  rehydrateSave();
  useGameStore.getState().reconcilePartyDoor(purse, uid);
}
