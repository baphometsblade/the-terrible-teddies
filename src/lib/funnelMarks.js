// Marks for the new-player funnel that happen before analytics may run.
// The landing and the age door sit in front of consent, so they only leave a
// flag. The flags stay on the device until the cookie choice is a yes or a no,
// so a closed tab does not lose the first visit. productEvents.flushFunnelMarks
// sends them once the choice is a yes. Nothing here stores a name, an email,
// a date of birth, or a token.

export const LANDING_ENTER_KEY = 'terrible-teddies-funnel-landing';
export const DOOR_PASS_KEY = 'terrible-teddies-funnel-door';
export const EMAIL_CONFIRM_KEY = 'terrible-teddies-funnel-confirm';
export const VISIT_DAY_KEY = 'terrible-teddies-visit-day';
export const FIRST_VISIT_KEY = 'terrible-teddies-first-visit';
export const DAY2_SENT_KEY = 'terrible-teddies-day2-sent';
export const DAY2_PENDING_KEY = 'terrible-teddies-day2-pending';

const storeOf = (storage, kind) => {
  if (storage !== undefined) return storage;
  try {
    if (typeof window === 'undefined') return null;
    return kind === 'session' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
};

const write = (storage, key, value) => {
  try {
    storage?.setItem(key, value);
    return true;
  } catch {
    return false;
  }
};

const read = (storage, key) => {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
};

const drop = (storage, key) => {
  try {
    storage?.removeItem(key);
  } catch {
    /* a blocked store just means the mark is gone */
  }
};

// A refused choice must not leave a mark for a later Allow to send. The
// consent record is read here so the landing and the door can stay free of
// the consent module.
const refused = (storage) => {
  const store = storeOf(storage, 'local');
  try {
    const record = JSON.parse(read(store, 'terrible-teddies-consent') || 'null');
    return record?.v === 1 && record.analytics === false;
  } catch {
    return false;
  }
};

const mark = (key, storage) => {
  if (refused(storage)) return false;
  return write(storeOf(storage, 'local'), key, '1');
};

/** The landing's way in was pressed. Kept until the cookie choice. */
export const markLandingEnter = (storage) => mark(LANDING_ENTER_KEY, storage);

/** The age door let this device in. Kept until the cookie choice. */
export const markDoorPass = (storage) => mark(DOOR_PASS_KEY, storage);

/** This load arrived from a sign-up confirmation link. The tokens stay out. */
export const markEmailConfirm = (storage) => mark(EMAIL_CONFIRM_KEY, storage);

export const takeMark = (key, storage) => {
  const store = storeOf(storage, 'local');
  if (read(store, key) !== '1') return false;
  drop(store, key);
  return true;
};

/** Drop the unsent funnel flags and the held events. A refused choice sends nothing. */
export function dropFunnelMarks(storage) {
  const store = storeOf(storage, 'local');
  drop(store, LANDING_ENTER_KEY);
  drop(store, DOOR_PASS_KEY);
  drop(store, EMAIL_CONFIRM_KEY);
  drop(store, DAY2_PENDING_KEY);
  drop(store, 'terrible-teddies-funnel-pending');
}

const dayOf = (now) => {
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const dayDiff = (from, to) => {
  const a = Date.parse(`${from}T00:00:00`);
  const b = Date.parse(`${to}T00:00:00`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
};

/** Records the first visit day on the device. Sends nothing. */
export function rememberVisitDay(now = Date.now(), storage) {
  const store = storeOf(storage, 'local');
  const today = dayOf(now);
  if (!today || !store) return today;
  if (!read(store, FIRST_VISIT_KEY)) write(store, FIRST_VISIT_KEY, today);
  write(store, VISIT_DAY_KEY, today);
  noteDayTwoVisit(now, storage);
  return today;
}

/**
 * A return on the calendar day after the first visit is noted on the device
 * even while the cookie choice is still open. The send waits for Allow.
 */
export function noteDayTwoVisit(now = Date.now(), storage) {
  const store = storeOf(storage, 'local');
  const today = dayOf(now);
  const first = read(store, FIRST_VISIT_KEY);
  if (!today || !store || !first || read(store, DAY2_SENT_KEY) || refused(storage)) return false;
  if (dayDiff(first, today) !== 1) return false;
  write(store, DAY2_PENDING_KEY, '1');
  return true;
}

/** Takes a day-two return noted before consent. */
export function takeDayTwoPending(storage) {
  const store = storeOf(storage, 'local');
  if (read(store, DAY2_PENDING_KEY) !== '1') return false;
  drop(store, DAY2_PENDING_KEY);
  if (read(store, DAY2_SENT_KEY)) return false;
  write(store, DAY2_SENT_KEY, dayOf(Date.now()) || '1');
  return true;
}

/**
 * Whether this visit is the calendar day after the first visit this device
 * recorded. The days themselves stay on the device and are never sent.
 * A first visit records today and is not a return. Day three and later are not
 * a day-two return.
 */
export function noteVisitDay(now = Date.now(), storage) {
  const store = storeOf(storage, 'local');
  const today = dayOf(now);
  if (!today || !store) return { day2: false, today };
  const first = read(store, FIRST_VISIT_KEY);
  write(store, VISIT_DAY_KEY, today);
  if (!first) {
    // A device that never recorded its first day is not a new player. Counting
    // today as day one would make tomorrow look like a day-two return.
    write(store, FIRST_VISIT_KEY, today);
    write(store, DAY2_SENT_KEY, today);
    return { day2: false, today };
  }
  if (!read(store, FIRST_VISIT_KEY)) write(store, FIRST_VISIT_KEY, first);
  if (read(store, DAY2_SENT_KEY)) return { day2: false, today };
  if (dayDiff(first, today) !== 1) return { day2: false, today };
  write(store, DAY2_SENT_KEY, today);
  return { day2: true, today };
}

/** True when the address is a sign-up confirmation, without reading the tokens. */
export function isConfirmLanding(href) {
  try {
    const url = new URL(String(href ?? ''), 'https://terribleteddies.vercel.app');
    const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
    const type = hash.get('type') || url.searchParams.get('type');
    if (type !== 'signup') return false;
    return hash.has('access_token') || url.searchParams.has('code') || hash.has('code');
  } catch {
    return false;
  }
}
