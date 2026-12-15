// The door: the first-launch adults-only check. This file is its pure half —
// what a device has answered, what a year of birth means, and how long the
// door takes to open — so it can sit on the boot path (main.jsx's gate reads
// it before anything is drawn) for a few hundred bytes, and so the e2e
// helper can import its key without a browser. No React, no Vite-only
// imports, nothing that runs at import time. The scene is TheDoor.jsx, a lazy
// chunk that only a device with no answer yet ever downloads.
//
// It is a courtesy gate in the fiction, not age verification: it takes the
// player's word, and nothing here claims otherwise.
//
// What is stored. One localStorage key, one JSON record, per device:
//
//     terrible-teddies-door = {"v":1,"state":"pass"|"declined","at":<epoch ms>}
//
// Never the year of birth. The year is typed, compared and dropped in memory;
// it is not stored, logged or sent (TheDoor.test.jsx and e2e/door.spec.js
// both go looking for it). `at` is for whoever reads the record later, not a
// clock check: a device whose clock was wrong when it answered must not be
// asked again, and must not have a decline lifted by it either.

export const DOOR_KEY = 'terrible-teddies-door';
export const DOOR_VERSION = 1;

// The door's answers. 'ask' is no answer yet.
export const DOOR_STATES = ['pass', 'declined'];

export const ADULT_AGE = 18;
// The earliest year the field takes: a typo guard, not a claim about anyone.
export const FIRST_YEAR = 1900;

// Where Bouncer Bruno's full-size card art lives (the door crops it to his
// shades). One constant, because the gate warms it up and the scene draws it.
export const DOOR_ART = '/cards/56.webp';

/**
 * The value to store for an answer: the JSON the contract above describes.
 * A string, ready for localStorage.setItem. `now` is an epoch in ms (or a
 * Date). Throws on a state it does not know: it is only ever called with a
 * literal, and a typo in one should fail loudly in a test, not store a record
 * every reader treats as "ask".
 */
export function doorRecord(state, now) {
  if (!DOOR_STATES.includes(state)) throw new RangeError(`unknown door state: ${state}`);
  const at = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(at)) throw new RangeError(`not a time: ${now}`);
  return JSON.stringify({ v: DOOR_VERSION, state, at });
}

/**
 * What a stored value says: 'pass', 'declined', or 'ask' for everything else
 * (nothing stored, a parse failure, another version, another shape). A record
 * this code cannot read must never be a pass.
 */
export function parseDoor(raw) {
  if (typeof raw !== 'string') return 'ask';
  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    return 'ask';
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return 'ask';
  if (record.v !== DOOR_VERSION) return 'ask';
  if (!DOOR_STATES.includes(record.state)) return 'ask';
  if (typeof record.at !== 'number' || !Number.isFinite(record.at)) return 'ask';
  return record.state;
}

/**
 * What this device has answered, from `storage` (a Storage, or anything with
 * getItem). A storage that throws (blocked, private mode) or is missing says
 * 'ask': the door is shown again, never a lockout and never a free pass.
 */
export function readDoor(storage) {
  try {
    return parseDoor(storage?.getItem(DOOR_KEY));
  } catch {
    return 'ask';
  }
}

/**
 * Writes an answer, and never throws: a storage that refuses (blocked, full)
 * just means the answer is not kept. Returns whether it was stored.
 */
export function writeDoor(storage, state, now = Date.now()) {
  try {
    storage.setItem(DOOR_KEY, doorRecord(state, now));
    return true;
  } catch {
    return false;
  }
}

/**
 * What a year of birth, typed in, comes to.
 *
 *   'invalid'  not four digits, or outside 1900 to this year
 *   'under'    under 18
 *   'ask'      turns 18 this year: only a birthday answer can tell
 *   'in'       18 or over
 *
 * The person is `thisYear - year` years old by the end of this year, so
 * more than 18 means they are an adult now whatever their birthday, fewer
 * means they are not, and exactly 18 depends on whether it has happened yet:
 * `hadBirthday` true is 'in', false is 'under', and until it is known (null
 * or undefined) the answer is 'ask'.
 *
 * `now` is an epoch or a Date. Surrounding whitespace is forgiven, and so is
 * a full-width "１９９０" (a CJK keyboard's digits), which NFKC folds to ASCII;
 * anything else that is not four digits is 'invalid'.
 */
export function checkAge(yearText, now = Date.now(), hadBirthday = null) {
  const text = String(yearText ?? '').normalize('NFKC').trim();
  if (!/^[0-9]{4}$/.test(text)) return 'invalid';
  const year = Number(text);
  const thisYear = new Date(now).getFullYear();
  if (year < FIRST_YEAR || year > thisYear) return 'invalid';
  const age = thisYear - year;
  if (age > ADULT_AGE) return 'in';
  if (age < ADULT_AGE) return 'under';
  if (hadBirthday === true) return 'in';
  if (hadBirthday === false) return 'under';
  return 'ask';
}

/**
 * What a date of birth, typed as YYYY-MM-DD, comes to.
 *
 *   'invalid'  not a real calendar date, before 1900-01-01, or still in the future
 *   'under'    under 18 on the player's own calendar day
 *   'in'       18 or over today
 *
 * The date is compared and dropped. It is not stored. A full date needs no
 * follow-up question: the birthday either has happened this year or it has not.
 * `now` is an epoch or a Date. Surrounding whitespace is forgiven, and so are
 * full-width digits, which NFKC folds to ASCII.
 */
/**
 * The calendar date a typed date of birth names, as [year, month, day], or
 * null when the text is not one of the forms the door reads.
 *
 *   YYYY-MM-DD            the ISO form the placeholder shows
 *   DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY
 *                         day first, the way Australia and most of the
 *                         world write a date; day and month may be one digit
 *   DDMMYYYY              the same day-first date with no separators
 *   YYYYMMDD              the ISO date with no separators
 *
 * A separated date is read day first: 03/04/2008 is 3 April, not 4 March.
 * Only when day first cannot be a date and month first can (12/25/1990,
 * the US order) is it read month first. Whether the date is real
 * (31 February, 29 February in a common year) is left to the caller.
 */
export function parseDateOfBirth(text) {
  const raw = String(text ?? '').normalize('NFKC').trim();
  let m;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw)) && /^\d{4}-\d{2}-\d{2}$/.test(raw)) return [Number(m[1]), Number(m[2]), Number(m[3])];
  if ((m = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/.exec(raw))) {
    const day = Number(m[1]);
    const month = Number(m[3]);
    // Day first, unless that cannot be a date and month first can (12/25/1990).
    if (month > 12 && day <= 12) return [Number(m[4]), day, month];
    return [Number(m[4]), month, day];
  }
  if (/^\d{8}$/.test(raw)) {
    const yearFirst = Number(raw.slice(0, 4));
    const yearLast = Number(raw.slice(4));
    // YYYYMMDD only when the first four digits are a year and the last four are not.
    if (yearFirst >= FIRST_YEAR && yearLast < FIRST_YEAR) return [yearFirst, Number(raw.slice(4, 6)), Number(raw.slice(6, 8))];
    return [yearLast, Number(raw.slice(2, 4)), Number(raw.slice(0, 2))];
  }
  return null;
}

/**
 * What a date of birth, typed as YYYY-MM-DD or day first (DD/MM/YYYY and the
 * forms parseDateOfBirth lists), comes to.
 *
 *   'invalid'  not a real calendar date, before 1900-01-01, or still in the future
 *   'under'    under 18 on the player's own calendar day
 *   'in'       18 or over today
 *
 * The date is compared and dropped. It is not stored. A full date needs no
 * follow-up question: the birthday either has happened this year or it has not.
 * `now` is an epoch or a Date. Surrounding whitespace is forgiven, and so are
 * full-width digits, which NFKC folds to ASCII. Days are compared on the
 * player's own calendar (local getters), never UTC, so a Brisbane morning is
 * not read as the day before.
 */
export function checkDateOfBirth(text, now = Date.now()) {
  const parts = parseDateOfBirth(text);
  if (!parts) return 'invalid';
  const [year, month, day] = parts;
  const dob = new Date(year, month - 1, day);
  if (dob.getFullYear() !== year || dob.getMonth() !== month - 1 || dob.getDate() !== day) return 'invalid';
  const clock = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(clock.getTime())) return 'invalid';
  const today = new Date(clock.getFullYear(), clock.getMonth(), clock.getDate());
  if (dob < new Date(FIRST_YEAR, 0, 1) || dob > today) return 'invalid';
  let age = today.getFullYear() - year;
  // A 29 February birthday falls on 1 March in a common year (as before).
  const anniversary = new Date(today.getFullYear(), month - 1, day);
  if (anniversary > today) age -= 1;
  return age >= ADULT_AGE ? 'in' : 'under';
}

/** SFW until a device has been let in. Opening and a decline stay SFW: the game is not up. */
export function contentMode(state) {
  return state === 'pass' ? 'nsfw' : 'sfw';
}

// Even reading `window.localStorage` throws under Lockdown Mode and in some
// private-mode states. A throw here is an "ask", which createDoor already
// treats as no answer; catching it at the getter keeps that throw out of
// every caller that forgets. The wrapper stays inside this file: door.js
// imports nothing, so the e2e helper can load the key from Node.
const browserStorage = () => {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
};

/**
 * One device's door: the stored answer, with the page's own memory behind it.
 *
 * With storage blocked an answer cannot be kept, so it lives here, in memory,
 * for the page's life: a pass lets the player play this session, and a
 * decline holds until the page is closed, rather than the door asking again
 * on the next re-render. (A reload is a new page, so with storage blocked a
 * declined device that reloads is asked again: the answer has nowhere to live.
 * Known and accepted: this is a courtesy gate, and the store's rating is the
 * real control.) `getStorage` is a function because even reading
 * `window.localStorage` can throw.
 *
 * Two rules keep a decline a decline:
 *  - it wins wherever it is found, in storage or in memory;
 *  - a pass never overwrites one. Two tabs can both be showing the door; the
 *    one that declines must not be undone by the other's pass, so a pass
 *    re-reads before it writes and gets the decline back.
 */
export function createDoor(getStorage = browserStorage) {
  let remembered = null;

  const stored = () => {
    try {
      return readDoor(getStorage());
    } catch {
      return 'ask';
    }
  };

  const read = () => {
    const kept = stored();
    if (kept === 'declined' || remembered === 'declined') return 'declined';
    return kept === 'pass' || remembered === 'pass' ? 'pass' : 'ask';
  };

  const answer = (state, now) => {
    if (state === 'pass' && read() === 'declined') return 'declined';
    remembered = state;
    try {
      writeDoor(getStorage(), state, now);
    } catch {
      // getStorage itself threw: the answer stays in memory.
    }
    return state;
  };

  return {
    /** 'pass' | 'declined' | 'ask' */
    read,
    /** Records a pass; returns 'pass', or 'declined' if a decline is already on record. */
    pass: (now) => answer('pass', now),
    /** Records a decline; returns 'declined'. */
    decline: (now) => answer('declined', now),
  };
}

// How long the door takes to open once a pass is in, in ms. TheDoor waits this
// long before it hands over to the game, and the animations in index.css are
// the same lengths (door.test.js reads the stylesheet to keep the two in
// step): the slot slides shut in 220, then the door swings in 700. The player's
// own settings shorten it: reduced motion is a 200 ms crossfade, and the
// in-game Animations switch is no ceremony at all.
export const OPENING_MS = Object.freeze({ full: 920, reduced: 200, off: 0 });

/** The opening's length for the player's motion settings. */
export const openingMs = ({ motionOff = false, reduced = false } = {}) => {
  if (motionOff) return OPENING_MS.off;
  return reduced ? OPENING_MS.reduced : OPENING_MS.full;
};
