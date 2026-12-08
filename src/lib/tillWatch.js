// The gem shop's opening night. A device that has met the closed shop is
// told, once, when card payments open: a queued announcement, and a
// "Now open" badge on the Shop tile until the Shop is opened with the till
// live. A device that never saw it closed is told nothing (there is no news
// in a shop that was always open).
//
// One localStorage record per device, beside the save and never in it: it
// is about this device's screen, not the account's progress, so it must not
// ride the cloud save to another device. Anything unreadable reads as "never
// saw it closed", which can only mean telling no one.

import { browserLocalStorage } from './safeStorage.js';

export const TILL_KEY = 'terrible-teddies-till';

const box = (storage) => storage ?? browserLocalStorage();

/** The record: { closedSeen, toasted, told }, every flag false when absent or unreadable. */
export function readTill(storage) {
  try {
    const raw = box(storage).getItem(TILL_KEY);
    const rec = raw ? JSON.parse(raw) : null;
    return {
      closedSeen: rec?.closedSeen === true,
      toasted: rec?.toasted === true,
      told: rec?.told === true,
    };
  } catch {
    return { closedSeen: false, toasted: false, told: false };
  }
}

function writeTill(next, storage) {
  try {
    box(storage).setItem(TILL_KEY, JSON.stringify({ v: 1, ...next }));
  } catch {
    // Storage refused: the news is simply not given, which is the safe miss.
  }
}

/** The closed gem shop was on screen. Idempotent; a later re-close starts nothing over. */
export function noteTillClosed(storage) {
  const rec = readTill(storage);
  if (rec.closedSeen) return;
  writeTill({ ...rec, closedSeen: true }, storage);
}

/** Whether this device has news: payments open, the shop once seen closed, the Shop not yet opened since. */
export function tillNews(paymentsOpen, storage) {
  if (!paymentsOpen) return false;
  const rec = readTill(storage);
  return rec.closedSeen && !rec.told;
}

/** Whether the one-time announcement is still owed (news, and not yet announced). */
export function tillAnnouncementDue(paymentsOpen, storage) {
  return tillNews(paymentsOpen, storage) && !readTill(storage).toasted;
}

export function markTillAnnounced(storage) {
  writeTill({ ...readTill(storage), toasted: true }, storage);
}

/** The Shop was opened with payments live: the badge has done its job. */
export function markTillTold(storage) {
  const rec = readTill(storage);
  if (!rec.closedSeen || rec.told) return;
  writeTill({ ...rec, told: true, toasted: true }, storage);
}

// The announcement, House voice: plain about payments, since it is about money.
export const TILL_OPEN_TOAST = Object.freeze({
  title: 'The gem shop is open',
  description: 'Buy Gems in the Shop takes cards now.',
});

export const TILL_BADGE = 'Now open';
