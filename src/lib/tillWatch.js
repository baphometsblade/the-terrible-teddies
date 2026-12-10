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

// The answer to the closed shop's "which would you buy" question: a gem
// bundle's id, or 'none'. Shaped, not listed: the bundle table lives in the
// Shop's chunk, and the Shop only ever offers its own ids.
export const WANT_NONE = 'none';
const isWant = (value) => value === WANT_NONE || (typeof value === 'string' && /^gems_[a-z]{1,12}$/.test(value));

/**
 * The record: { closedSeen, toasted, told, wanted, counted }; flags false and
 * wanted null when absent or unreadable. `counted` is whether PostHog has
 * `wanted`. A pick kept before that was remembered reads as not counted:
 * nothing says it was sent, so it is sent once when it can be.
 */
export function readTill(storage) {
  try {
    const raw = box(storage).getItem(TILL_KEY);
    const rec = raw ? JSON.parse(raw) : null;
    const wanted = isWant(rec?.wanted) ? rec.wanted : null;
    return {
      closedSeen: rec?.closedSeen === true,
      toasted: rec?.toasted === true,
      told: rec?.told === true,
      wanted,
      counted: wanted !== null && rec?.counted === true,
    };
  } catch {
    return { closedSeen: false, toasted: false, told: false, wanted: null, counted: false };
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

/**
 * The player's pick in the closed shop. Returns whether it changed. A new
 * pick is not counted yet (countWanted sends it). A pick the storage refuses
 * still counts as changed: the count does not depend on this device
 * remembering it.
 */
export function noteWanted(choice, storage) {
  if (!isWant(choice)) return false;
  const rec = readTill(storage);
  if (rec.wanted === choice) return false;
  writeTill({ ...rec, wanted: choice, counted: false }, storage);
  return true;
}

// Picks handed to analytics this page load: each still on its way, with who
// is waiting to hear that it landed (PostHog's SDK loads late, and may not
// load at all), or landed. In memory, so a pick goes once a page load
// whatever the storage keeps: a storage that would not keep the count had
// the poll's mount and the Shop's send the kept pick twice on every open.
const sends = new Map();

/** Test hook: a new page load's memory. */
export function resetPickSendsForTests() {
  sends.clear();
}

/**
 * Count the pick `choice`: once, and only once PostHog has it.
 * `send(choice, onSent)` hands it to analytics and returns whether it went
 * (product analytics on, and the player allowed it); analytics calls onSent
 * when PostHog itself has it, at once or later, and never if it is refused
 * or dropped. Only that marks the kept pick counted, and only if the record
 * still holds that pick. A pick already counted, on its way or landed this
 * page load is not sent again; one that could not be sent goes the first
 * time it can. `onCounted(choice)`, if given, is told when the pick lands,
 * now or later. Returns whether the pick is counted now: the line may say so
 * only then.
 */
export function countWanted(choice, send, onCounted, storage) {
  if (!isWant(choice)) return false;
  const rec = readTill(storage);
  if (rec.wanted === choice && rec.counted) return true;
  const known = sends.get(choice);
  if (known?.landed) {
    if (rec.wanted === choice) writeTill({ ...rec, counted: true }, storage);
    return true;
  }
  if (known) {
    if (onCounted) known.listeners.add(onCounted);
    return false;
  }
  const entry = { landed: false, listeners: new Set(onCounted ? [onCounted] : []) };
  sends.set(choice, entry);
  const went = send(choice, () => {
    entry.landed = true;
    const now = readTill(storage);
    if (now.wanted === choice && !now.counted) writeTill({ ...now, counted: true }, storage);
    for (const listener of entry.listeners) {
      try {
        listener(choice);
      } catch {
        // One listener's failure is its own: the count and the rest stand.
      }
    }
    entry.listeners.clear();
  });
  if (!went && !entry.landed) sends.delete(choice);
  return entry.landed;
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

// The closed shop's answer to a pick, House voice. `option` is the Shop's
// { label, price } (price null for "None of these"); `counted` is whether
// PostHog has the pick (countWanted), so the line never claims a count that
// was not made.
export function wantedLine(option, counted) {
  const what = option.price ? `${option.label} at ${option.price}` : 'none of these';
  const tail = counted ? ' Your pick is counted, with the analytics you allowed.' : '';
  return `Noted: ${what}. This device hears when the till opens.${tail}`;
}
