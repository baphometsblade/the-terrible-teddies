// Marks for the new-player funnel that happen before analytics may run.
// The landing and the age door sit in front of consent, so they only leave a
// flag. productEvents.flushFunnelMarks sends the flags once the cookie choice
// is a yes. Nothing here stores a name, an email, a date of birth, or a token.

export const LANDING_ENTER_KEY = 'terrible-teddies-funnel-landing';
export const DOOR_PASS_KEY = 'terrible-teddies-funnel-door';
export const EMAIL_CONFIRM_KEY = 'terrible-teddies-funnel-confirm';
export const VISIT_DAY_KEY = 'terrible-teddies-visit-day';
export const DAY2_SENT_KEY = 'terrible-teddies-day2-sent';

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

/** The landing's way in was pressed. Session only: a later visit is a new landing. */
export const markLandingEnter = (storage) => write(storeOf(storage, 'session'), LANDING_ENTER_KEY, '1');

/** The age door let this device in. Session only. */
export const markDoorPass = (storage) => write(storeOf(storage, 'session'), DOOR_PASS_KEY, '1');

/** This load arrived from a sign-up confirmation link. Session only; the tokens stay out. */
export const markEmailConfirm = (storage) => write(storeOf(storage, 'session'), EMAIL_CONFIRM_KEY, '1');

export const takeMark = (key, storage) => {
  const store = storeOf(storage, 'session');
  if (read(store, key) !== '1') return false;
  drop(store, key);
  return true;
};

const dayOf = (now) => {
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

/**
 * Whether this visit is a return on a later calendar day than the last one
 * this device recorded. The day itself is kept only on the device, never sent.
 * A first visit records today and is not a return. The same day is not a return.
 */
export function noteVisitDay(now = Date.now(), storage) {
  const store = storeOf(storage, 'local');
  const today = dayOf(now);
  if (!today || !store) return { day2: false, today };
  const last = read(store, VISIT_DAY_KEY);
  write(store, VISIT_DAY_KEY, today);
  if (!last || last === today) return { day2: false, today };
  const sent = read(store, DAY2_SENT_KEY);
  if (sent === today) return { day2: false, today };
  write(store, DAY2_SENT_KEY, today);
  return { day2: true, today };
}

/** True when the address is a sign-up confirmation, without reading the tokens. */
export function isConfirmLanding(href) {
  try {
    const url = new URL(String(href ?? ''), 'https://terribleteddies.vercel.app');
    const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
    const type = hash.get('type') || url.searchParams.get('type');
    if (type !== 'signup' && type !== 'email' && type !== 'magiclink') return false;
    return hash.has('access_token') || url.searchParams.has('code') || hash.has('code');
  } catch {
    return false;
  }
}
