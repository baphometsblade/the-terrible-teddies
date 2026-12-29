import { DOOR_KEY } from './door.js';
import { SLOW_DOWN_ANY, playerFacingError } from './network.js';
import { browserLocalStorage, browserSessionStorage } from './safeStorage.js';

// What Settings says when an account export or deletion does not land.
// The SQL uses PT401 / PT429; a dead network uses the same sentences as the
// rest of the game. Of the three only a deletion changes anything, so it alone
// is not told "Nothing was changed" when the answer was lost.
//
// "slow down" (PT429) is a different limit for each thing that can be asked:
// the staff counts are paced over a minute, downloads over an hour and
// deletions over a day (check_rate_limit's table; src/lib/accountData.test.js
// reads the figures out of the newest migration that defines it). So the line
// for it names the thing, and a caller that does not say what it asked gets
// the one that is true of all of them, with no number and no length of time.
export const ACCOUNT_LIMITS = Object.freeze({
  export: Object.freeze({ tries: 3, seconds: 3600 }), // 'data_export': export_my_data
  delete: Object.freeze({ tries: 2, seconds: 86400 }), // 'data_delete': delete_my_account
  staff: Object.freeze({ tries: 30, seconds: 60 }), // 'admin_stats': admin_growth_stats
});

export const SLOW_DOWN_LINES = Object.freeze({
  export: `Downloads are limited to ${ACCOUNT_LIMITS.export.tries} an hour. Wait up to an hour, then try again.`,
  delete: `Deleting is limited to ${ACCOUNT_LIMITS.delete.tries} tries a day. Wait up to a day, then try again.`,
  staff: 'Give it a minute, then try again.',
});

export { SLOW_DOWN_ANY };

/**
 * The words for a failed account call. `action` is what was asked ('export',
 * 'delete' or 'staff'), and matters for one answer only: how long a refusal
 * for going too fast lasts.
 */
export function accountActionMessage(error, fallback, action) {
  const code = error && typeof error === 'object' ? String(error.code || '') : '';
  const message = error && typeof error === 'object' && typeof error.message === 'string' ? error.message : '';
  if (code === 'PT429' || /slow down/i.test(message)) {
    // An own entry only: an action of "constructor" is not a line.
    return (Object.prototype.hasOwnProperty.call(SLOW_DOWN_LINES, action) && SLOW_DOWN_LINES[action]) || SLOW_DOWN_ANY;
  }
  if (code === 'PT401' || /not signed in/i.test(message)) return 'Sign in, then try again.';
  return playerFacingError(error, fallback, { writes: action === 'delete' });
}

export function isExportPayload(data) {
  return !!data && typeof data === 'object' && !Array.isArray(data) && typeof data.exported_at === 'string';
}

export const EXPORT_FILENAME = 'terrible-teddies-account.json';

/**
 * Wipe this device's copy of the account and leave the door's answer.
 * Payment screens and the game save live under these prefixes; the door
 * record is the device's, not the account's.
 */
export function clearLocalAccount(local = browserLocalStorage(), session = browserSessionStorage()) {
  let door = null;
  try {
    door = local.getItem(DOOR_KEY);
  } catch {
    door = null;
  }
  try { local.clear(); } catch { /* the wrapper does not throw; a stand-in might */ }
  if (door !== null) {
    try { local.setItem(DOOR_KEY, door); } catch { /* kept in memory by the wrapper when it can */ }
  }
  try { session.clear(); } catch { /* same */ }
}

export function exportJson(data) {
  return JSON.stringify(data, null, 2);
}
