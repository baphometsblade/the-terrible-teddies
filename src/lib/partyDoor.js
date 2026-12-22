// Tonight's door on The Naughty List. The server names the Brisbane day and
// the coins (supabase/migrations/20261205132039_party_doors.sql). This module
// only checks that answer and words it. A payload that does not match the
// purse is ignored, so a made-up total cannot be credited.

export const PARTY_DOOR_COINS = 40;
export const PARTY_PURSE_CAP = PARTY_DOOR_COINS * 40;
export const PARTY_SEASON_ID = 'naughty-list';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const PARTY_KICKER = 'The door, tonight';
export const PARTY_BUTTON = 'Open the door';
export const PARTY_PENDING = 'Opening';
export const PARTY_DONE = 'This door is open. The next one is not decent until tomorrow.';
export const PARTY_SEE = 'See the door';
export const PARTY_QUIET = 'The house did not hear that. The door is still shut.';

export const partyNight = (night, nights) => `Night ${night} of ${nights}.`;
export const partyOffer = (coins) => `${coins} coins. Once. A missed night stays shut.`;
export const partyPaid = (coins) => `${coins} coins on the tab.`;
export const partyShut = (night, nights) => `Night ${night} of ${nights} is still shut.`;

/** Shift a YYYY-MM-DD by whole days, in UTC so a local zone cannot roll it. */
export const shiftIsoDate = (iso, days) => {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
};

/**
 * The door the server actually described, or null when the answer is closed,
 * signed out, or not a purse this client will credit. `claimed` is whether
 * today's date is in the opened list, not a separate flag the caller can flip.
 */
export function parsePartyDoor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.ok !== true || raw.open !== true) return null;
  if (raw.season_id !== PARTY_SEASON_ID) return null;
  if (typeof raw.door_date !== 'string' || !DATE.test(raw.door_date)) return null;
  if (raw.coins !== PARTY_DOOR_COINS) return null;
  const { nights, night } = raw;
  if (!Number.isInteger(nights) || nights < 1 || nights > 40) return null;
  if (!Number.isInteger(night) || night < 1 || night > nights) return null;
  const opened = Array.isArray(raw.opened)
    ? [...new Set(raw.opened.filter((day) => typeof day === 'string' && DATE.test(day)))].sort()
    : [];
  if (!Number.isInteger(raw.purse) || raw.purse !== opened.length * PARTY_DOOR_COINS) return null;
  if (raw.purse > PARTY_PURSE_CAP) return null;
  return Object.freeze({
    open: true,
    seasonId: PARTY_SEASON_ID,
    doorDate: raw.door_date,
    night,
    nights,
    coins: PARTY_DOOR_COINS,
    claimed: opened.includes(raw.door_date),
    purse: raw.purse,
    opened: Object.freeze(opened),
  });
}

/** Seven nights around tonight, clamped to the party. Each cell says its state in words. */
export function doorWindow(door) {
  const width = Math.min(7, door.nights);
  let start = door.night - 3;
  if (start < 1) start = 1;
  if (start > door.nights - width + 1) start = Math.max(1, door.nights - width + 1);
  const opened = new Set(door.opened);
  const cells = [];
  for (let night = start; night < start + width; night += 1) {
    const date = shiftIsoDate(door.doorDate, night - door.night);
    let state = 'later';
    if (date === door.doorDate) state = door.claimed ? 'opened' : 'ready';
    else if (opened.has(date)) state = 'opened';
    else if (date < door.doorDate) state = 'missed';
    cells.push({ night, date, state });
  }
  return cells;
}

const CELL_WORD = { ready: 'ready', opened: 'opened', missed: 'missed', later: 'later' };

export const cellLabel = (cell) => `Night ${cell.night}, ${CELL_WORD[cell.state] || 'later'}`;

// Brisbane is UTC+10 all year (no daylight saving). The migration pins the
// same boundary: 14:00 UTC is the next Brisbane date. The client uses it only
// to decide when to ask the server again. The server still names the day.
const BRISBANE_OFFSET_MS = 10 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function brisbaneDate(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Brisbane',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/** Milliseconds until the next Brisbane calendar date. Never zero. */
export function msUntilBrisbaneDate(now = Date.now()) {
  const into = (now + BRISBANE_OFFSET_MS) % DAY_MS;
  return into === 0 ? DAY_MS : DAY_MS - into;
}

/**
 * The most recent Brisbane midnight at or before `now`, in epoch ms. A read
 * that started before it answered for the previous night.
 */
export function lastBrisbaneMidnight(now = Date.now()) {
  return now + msUntilBrisbaneDate(now) - DAY_MS;
}

/** True when the door on screen is a previous Brisbane date. */
export function partyDoorStale(doorDate, now = new Date()) {
  if (typeof doorDate !== 'string' || doorDate.length === 0) return false;
  return doorDate !== brisbaneDate(now);
}
