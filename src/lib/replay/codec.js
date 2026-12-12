// A replay is a few kilobytes of what was asked, not a film of what it looked
// like. The engine deals from the seed and walks the intents.

import { ENGINE_VERSION, framesFrom, replay, stateHash } from '../combat/engine.js';
import { cardsFor } from '../pvp/decks.js';
import { safeName } from '../social/ladder.js';

export const REPLAY_BYTE_BUDGET = 8192;
// Longest deck a stored log may carry, per side. A deal is ten cards at the
// most today; the engine stamps and shuffles every id it is given, so this is
// the bound on what a hostile log can make one walk cost.
export const REPLAY_DECK_MAX = 40;
// Longest seat name a log may arrive with. The bar's own limit on a nickname is
// 20 (set_player_username); the rest is slack for the free text an older bundle
// sends, which is cut down to a printable name before the night is kept.
export const REPLAY_NAME_MAX = 64;
export { ENGINE_VERSION };

export function packAction(action) {
  const intent = action?.intent || {};
  const row = { s: action.seat, t: intent.type };
  if (action.server) row.server = 1;
  if (intent.instanceId) row.i = intent.instanceId;
  if (intent.attackerId) row.a = intent.attackerId;
  if (intent.targetId) row.g = intent.targetId;
  if (intent.tauntId) row.e = intent.tauntId;
  if (Array.isArray(intent.toss) && intent.toss.length) row.toss = intent.toss;
  return row;
}

export function unpackAction(row) {
  const intent = { type: row.t };
  if (row.i) intent.instanceId = row.i;
  if (row.a) intent.attackerId = row.a;
  if (row.g) intent.targetId = row.g;
  if (row.e) intent.tauntId = row.e;
  if (row.toss) intent.toss = row.toss;
  return { seat: row.s, intent, server: row.server === 1 };
}

export function packLog({
  seed, deckA, deckB, rules, first = 'a', names = ['You', 'Them'], kind = 'pvp',
  actions = [], preserveOrder = false,
}) {
  const setup = {
    v: ENGINE_VERSION,
    seed,
    deckA,
    deckB,
    nameA: names[0],
    nameB: names[1],
    rules,
    first,
    preserveOrder,
  };
  const played = replay(setup, actions);
  if (!played.ok) return null;
  const log = {
    v: ENGINE_VERSION,
    seed,
    a: deckA.map((card) => card.id ?? card),
    b: deckB.map((card) => card.id ?? card),
    rules,
    first,
    names,
    kind,
    order: preserveOrder ? 1 : 0,
    intents: actions.map(packAction),
    hash: played.hash,
  };
  return logBytes(log) <= REPLAY_BYTE_BUDGET ? log : null;
}

export function logBytes(log) {
  return JSON.stringify(log || {}).length;
}

const KINDS = ['pvp', 'ghost', 'house'];
const CARD_ID = /^[A-Za-z0-9_.-]{1,40}$/;

const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const deckIds = (list) => Array.isArray(list)
  && list.length >= 1
  && list.length <= REPLAY_DECK_MAX
  && list.every((id) => (typeof id === 'number' ? Number.isInteger(id) : typeof id === 'string' && CARD_ID.test(id)));

// Two names, each text of a length a nickname could be. They are not asked to
// be printable here: a bundle cached from before the save was checked sends the
// nickname as it was typed (accents, apostrophes, emoji, a single letter), and
// a save that refused it was a night with no replay and no word as to why. The
// save cuts them down with cleanName instead, once the log has been walked as
// it was sent.
const nameList = (names) => Array.isArray(names)
  && names.length === 2
  && names.every((name) => typeof name === 'string' && name.length <= REPLAY_NAME_MAX);

/**
 * A seat name the bar can print, made of whatever was typed: an accented
 * letter gives up its mark (Jose), what the bar will not print is dropped
 * (OBrien), white space becomes one space, the rest is cut to 24, and a name
 * with fewer than two characters left is the seat's default. Anything that is
 * not text is the default too. What comes back is always one safeName lets
 * through as it stands, or the fallback.
 *
 * The client cuts its own nickname with this before the tape is hashed, and
 * the replay function cuts what an older bundle sent. The engine hashes the
 * seat names, so a log whose names change has to be walked again (see
 * supabase/functions/replay/guards.js).
 */
export function cleanName(value, fallback) {
  if (typeof value !== 'string') return fallback;
  // NFKD splits an accented letter into the letter and its mark, so dropping
  // what the bar will not print drops the mark and leaves the letter. It also
  // folds the width and ligature variants (a full-width A, "fi") back to plain.
  const text = value
    .normalize('NFKD')
    .replace(/\s+/g, ' ')
    .replace(/[^A-Za-z0-9 _.!?-]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, 24)
    .trim();
  return safeName(text, fallback);
}

/**
 * Why a log must not reach the engine: 'size' (past the budget), 'incompatible'
 * (another engine version), 'bad' (not the shape packLog writes), or null.
 *
 * The log arrives as a stranger's JSON, and the engine believes what it is
 * handed: a deck of twenty thousand ids is twenty thousand stamped cards, and
 * an `intents` that is a string throws. So the text is measured first, and
 * only a log that fits is looked into at all.
 */
export function logProblem(log) {
  if (!isPlain(log)) return 'bad';
  // JSON.parse takes nesting a hundred thousand deep without trouble, and
  // printing it back overflows the stack. A log that cannot be measured is
  // far past the budget, so it is answered as one rather than thrown.
  let bytes;
  try {
    bytes = logBytes(log);
  } catch (err) {
    if (err instanceof RangeError) return 'size';
    throw err;
  }
  if (bytes > REPLAY_BYTE_BUDGET) return 'size';
  if (!Number.isInteger(log.v)) return 'bad';
  if (log.v !== ENGINE_VERSION) return 'incompatible';
  if (typeof log.seed !== 'number' || !Number.isFinite(log.seed)) return 'bad';
  if (!deckIds(log.a) || !deckIds(log.b)) return 'bad';
  if (!nameList(log.names)) return 'bad';
  if (log.rules != null && !isPlain(log.rules)) return 'bad';
  if (log.first != null && log.first !== 'a' && log.first !== 'b') return 'bad';
  if (log.order != null && log.order !== 0 && log.order !== 1) return 'bad';
  if (log.kind != null && !KINDS.includes(log.kind)) return 'bad';
  if (log.hash != null && typeof log.hash !== 'string') return 'bad';
  if (!Array.isArray(log.intents)) return 'bad';
  for (let i = 0; i < log.intents.length; i += 1) {
    const row = log.intents[i];
    if (!isPlain(row) || (row.s !== 'a' && row.s !== 'b') || typeof row.t !== 'string' || row.t.length > 16) {
      return 'bad';
    }
  }
  return null;
}

/** True when the engine may be asked to walk this log. See logProblem. */
export const validLogShape = (log) => logProblem(log) === null;

/** Card records for a stored id list. Null when the catalog has moved on. */
export function decksFrom(log) {
  if (!log || log.v !== ENGINE_VERSION) return null;
  const deckA = cardsFor(log.a || []);
  const deckB = cardsFor(log.b || []);
  if (!deckA || !deckB) return null;
  return { deckA, deckB };
}

// A stored name is drawn as text on the table, so whatever is not a string
// (a row from before names were checked) is the seat's default, not an object
// for the page to choke on.
const seatName = (name, fallback) => (typeof name === 'string' && name ? name : fallback);

export function setupFrom(log) {
  const decks = decksFrom(log);
  if (!decks) return null;
  return {
    v: log.v,
    seed: log.seed,
    deckA: decks.deckA,
    deckB: decks.deckB,
    nameA: seatName(log.names?.[0], 'You'),
    nameB: seatName(log.names?.[1], 'Them'),
    rules: log.rules,
    first: log.first === 'b' ? 'b' : 'a',
    preserveOrder: log.order === 1,
  };
}

export function actionsFrom(log) {
  return (log?.intents || []).map(unpackAction);
}

export function playLog(log) {
  const setup = setupFrom(log);
  if (!setup) return { ok: false, error: log?.v !== ENGINE_VERSION ? 'incompatible' : 'deck' };
  const frames = framesFrom(setup, actionsFrom(log));
  if (!frames.ok) return frames;
  if (log.hash && frames.hash !== log.hash) return { ok: false, error: 'hash', frames: frames.frames };
  return frames;
}

export function witnessedHash(log) {
  const setup = setupFrom(log);
  if (!setup) return '';
  const played = replay(setup, actionsFrom(log));
  return played.ok ? played.hash : '';
}

export { stateHash };
