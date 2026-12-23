// The fight log: one small row for every fight that ends, newest last, kept in
// the save (gameStore's `fightLog`) and read by The Slate in Player Stats.
//
// Pure, and it imports nothing: the store imports it on the way to the menu,
// and a stats screen must not cost the menu anything.
//
// The save goes to the account on every change (cloudSave.js), so a row is
// single letters and only what the fight was: about 90 bytes, 3 kB for the
// lot. A fact the board did not have is left out rather than guessed, and
// every reader below copes with a row that lacks it.
//
//   t  when it ended, in whole seconds since 1970
//   w  1 won, 0 lost
//   m  where: one of FIGHT_MODES
//   d  the difficulty Chuck was dealt at (not set for the ladder or a Pub
//      Brawl, where the player does not choose one)
//   r  the house rule, when it was not the standard one
//   n  the turn it ended on
//   h  the player's health when it ended. For a fight they gave up, what they
//      still had
//   b  the card id of the bear that did the most damage for them
//   k  a short key for the deck (deckKey)
//   q  1 when they gave it up: a concede, or walking away

export const FIGHT_LOG_MAX = 30;

export const FIGHT_MODES = Object.freeze(['house', 'nightly', 'ladder', 'pub', 'practice']);
export const FIGHT_DIFFICULTIES = Object.freeze(['easy', 'normal', 'hard']);

// How many fights a win rate needs behind it before it is shown. Two wins out
// of two is not "100%", it is two wins.
export const RATE_MIN_FIGHTS = 5;

// A night at the bar runs until five in the morning: a fight at half past
// midnight belongs to the night before.
export const NIGHT_ENDS_HOUR = 5;

const whole = (value, max) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n))) : null;
};

const CARD_ID = /^[a-z0-9][a-z0-9-]{0,39}$/i;
const cardId = (value) => {
  if (Number.isInteger(value)) return value > 0 && value < 100000 ? value : null;
  return typeof value === 'string' && CARD_ID.test(value) ? value : null;
};

/**
 * One row, well formed, or null when it does not say when it was or how it
 * went. Always the same keys in the same order for the same facts, so a row
 * that has been to the account and back is the row that was sent.
 */
const cleanRow = (row) => {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const t = Number(row.t);
  if (!Number.isInteger(t) || t <= 0 || t > 1e11) return null;
  const w = row.w === 1 || row.w === true ? 1 : row.w === 0 || row.w === false ? 0 : null;
  if (w === null) return null;
  const out = { t, w };
  if (FIGHT_MODES.includes(row.m)) out.m = row.m;
  if (FIGHT_DIFFICULTIES.includes(row.d)) out.d = row.d;
  if (typeof row.r === 'string' && /^[a-z][a-z0-9-]{0,23}$/i.test(row.r) && row.r !== 'standard') out.r = row.r;
  const n = whole(row.n, 999);
  if (n) out.n = n;
  const h = whole(row.h, 999);
  if (h !== null) out.h = h;
  const b = cardId(row.b);
  if (b !== null) out.b = b;
  if (typeof row.k === 'string' && /^[a-z0-9]{1,8}$/.test(row.k)) out.k = row.k;
  if (w === 0 && (row.q === 1 || row.q === true)) out.q = 1;
  return out;
};

/** The log as the save keeps it: well-formed rows only, the newest thirty. */
export const normalizeFightLog = (list) => (
  Array.isArray(list) ? list.map(cleanRow).filter(Boolean).slice(-FIGHT_LOG_MAX) : []
);

/**
 * A short key for a deck: the same cards give the same key whatever order they
 * are in, so putting a deck back together finds its record again.
 */
export const deckKey = (ids) => {
  if (!Array.isArray(ids) || !ids.length) return null;
  const text = ids.map(String).sort().join(',');
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
};

/**
 * The row for a fight that has just ended.
 * @param {boolean} won
 * @param {{ mode?: string, difficulty?: string|null, rule?: string|null, turns?: number,
 *   health?: number, bear?: number|string|null, deck?: Array<number|string>|null,
 *   quit?: boolean, at?: number }} [facts] What the board knew. `at` is epoch ms.
 */
export const fightRow = (won, facts) => {
  const f = facts || {};
  return cleanRow({
    t: Math.floor((Number.isFinite(f.at) ? f.at : Date.now()) / 1000),
    w: won ? 1 : 0,
    m: f.mode,
    d: f.difficulty,
    r: f.rule,
    n: f.turns,
    h: f.health,
    b: f.bear,
    k: deckKey(f.deck),
    q: f.quit === true,
  });
};

/** The log with this fight on the end of it. Never changes the one it is given. */
export const chalkUp = (log, won, facts) => normalizeFightLog([...(Array.isArray(log) ? log : []), fightRow(won, facts)]);

// ---------------------------------------------------------------- reading it

/** How a set of fights went. `rate` is null until there are enough of them. */
export const tally = (rows) => {
  const fights = rows.length;
  const won = rows.reduce((sum, row) => sum + row.w, 0);
  return {
    fights,
    won,
    lost: fights - won,
    rate: fights >= RATE_MIN_FIGHTS ? Math.round((won / fights) * 100) : null,
  };
};

/** The tally for each value of one fact, in `order`, leaving out what was never played. */
export const splitBy = (rows, key, order) => order
  .map((id) => ({ id, ...tally(rows.filter((row) => row[key] === id)) }))
  .filter((row) => row.fights > 0);

/** The run the log ends on: how many in a row, and whether they were wins. */
export const currentRun = (rows) => {
  if (!rows.length) return null;
  const last = rows[rows.length - 1].w;
  let run = 0;
  for (let i = rows.length - 1; i >= 0 && rows[i].w === last; i -= 1) run += 1;
  return { won: last === 1, run };
};

/**
 * The bear that wins fights: the one that was the best on the table in the most
 * wins, and on a tie the one that did it most recently.
 */
export const winningBear = (rows) => {
  const seen = new Map();
  rows.forEach((row, i) => {
    if (row.w !== 1 || row.b === undefined) return;
    const id = String(row.b);
    const prev = seen.get(id) || { id: row.b, wins: 0, last: 0 };
    seen.set(id, { ...prev, wins: prev.wins + 1, last: i });
  });
  let best = null;
  for (const row of seen.values()) {
    if (!best || row.wins > best.wins || (row.wins === best.wins && row.last > best.last)) best = row;
  }
  return best && { id: best.id, wins: best.wins, named: [...seen.values()].reduce((sum, row) => sum + row.wins, 0) };
};

/** The evening a moment belongs to, as a local date at midnight. */
export const nightOf = (seconds) => {
  const at = new Date(seconds * 1000);
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() - (at.getHours() < NIGHT_ENDS_HOUR ? 1 : 0));
};

/**
 * The night with the most fights on it, the latest one on a tie. Null while no
 * night has had more than one, because then no night is the busiest.
 */
export const busiestNight = (rows) => {
  const nights = new Map();
  rows.forEach((row) => {
    const night = nightOf(row.t);
    const key = night.getTime();
    nights.set(key, [...(nights.get(key) || []), row]);
  });
  let best = null;
  for (const [key, list] of nights) {
    if (list.length < 2) continue;
    if (!best || list.length > best.fights || (list.length === best.fights && key > best.night.getTime())) {
      best = { night: new Date(key), ...tally(list) };
    }
  }
  return best;
};

/** How a deck has done since the log began, or null when it has not fought. */
export const deckRecord = (rows, ids) => {
  const key = deckKey(ids);
  const mine = key ? rows.filter((row) => row.k === key) : [];
  return mine.length ? tally(mine) : null;
};
