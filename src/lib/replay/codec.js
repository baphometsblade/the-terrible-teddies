// A replay is a few kilobytes of what was asked, not a film of what it looked
// like. The engine deals from the seed and walks the intents.

import { ENGINE_VERSION, framesFrom, replay, stateHash } from '../combat/engine.js';
import { cardsFor } from '../pvp/decks.js';
import { safeName } from '../social/ladder.js';
import { MODIFIERS } from '../dailyFight.js';
import {
  HOUSE_MAX_ACTIONS, applyHouseIntent, createHouseFight, houseHash,
} from '../houseBattle.js';
import { rewardCatalog } from '../houseCards.js';
import { engineFromDeal, HOUSE_ENGINE_VERSION, LEGACY_HOUSE_ENGINE } from '../houseEngine.js';
import { hashString } from '../combat/rng.js';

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
  // A house night the server dealt walks the house engine, not Pub Brawl.
  // `v` stays ENGINE_VERSION so replay_put (which still checks v = 1) can
  // keep it; `walk` is the discriminant. ENGINE_VERSION itself does not move.
  if (log.walk === 'house' && log.board === 1) {
    if (!Number.isInteger(log.v)) return 'bad';
    if (log.v !== ENGINE_VERSION) return 'incompatible';
    if (!isPlain(log.deal) || !houseIdList(log.deal.player_ids) || !houseIdList(log.deal.opponent_ids)) return 'bad';
    if (!nameList(log.names)) return 'bad';
    if (log.hash != null && typeof log.hash !== 'string') return 'bad';
    return boardLogProblem(log);
  }
  if (log.walk === 'house') return houseLogProblem(log);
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
  if (log?.walk === 'house') return playHouseLog(log);
  const setup = setupFrom(log);
  if (!setup) return { ok: false, error: log?.v !== ENGINE_VERSION ? 'incompatible' : 'deck' };
  const frames = framesFrom(setup, actionsFrom(log));
  if (!frames.ok) return frames;
  if (log.hash && frames.hash !== log.hash) return { ok: false, error: 'hash', frames: frames.frames };
  return frames;
}

export function witnessedHash(log) {
  if (log?.walk === 'house') {
    const played = playHouseLog(log);
    return played.ok ? played.hash : '';
  }
  const setup = setupFrom(log);
  if (!setup) return '';
  const played = replay(setup, actionsFrom(log));
  return played.ok ? played.hash : '';
}

export { stateHash };

// --- House nights the server dealt ---------------------------------------
// Pub Brawl logs keep `intents` and ENGINE_VERSION. A house log keeps the
// locked deal and `fight.actions`. The two never share a walk: feeding house
// actions to the Pub Brawl engine is what refused most of Chuck's moves.

const HOUSE_WALKS = new Set(['house']);
const HOUSE_KINDS = new Set(['house', 'ghost']);
const HOUSE_INTENTS = new Set(['mulligan', 'play', 'attack', 'end', 'rally', 'concede']);
const HOUSE_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const HOUSE_CATALOG = new Map(rewardCatalog().map((card) => [String(card.id), card]));

const houseCardsFrom = (ids) => {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > REPLAY_DECK_MAX) return null;
  const cards = [];
  for (let i = 0; i < ids.length; i += 1) {
    const card = HOUSE_CATALOG.get(String(ids[i]));
    if (!card) return null;
    cards.push(card);
  }
  return cards;
};

const houseIdList = (list) => Array.isArray(list)
  && list.length >= 1
  && list.length <= REPLAY_DECK_MAX
  && list.every((id) => (typeof id === 'number' ? Number.isInteger(id) : typeof id === 'string' && CARD_ID.test(id)));

function houseLogProblem(log) {
  if (!Number.isInteger(log.v)) return 'bad';
  if (log.v !== ENGINE_VERSION) return 'incompatible';
  if (!HOUSE_WALKS.has(log.walk)) return 'bad';
  if (typeof log.seed !== 'number' || !Number.isFinite(log.seed)) return 'bad';
  if (log.engine != null && log.engine !== LEGACY_HOUSE_ENGINE && log.engine !== HOUSE_ENGINE_VERSION) {
    return 'incompatible';
  }
  if (!isPlain(log.deal)) return 'bad';
  if (!houseIdList(log.deal.player_ids) || !houseIdList(log.deal.opponent_ids)) return 'bad';
  if (log.deal.difficulty != null && typeof log.deal.difficulty !== 'string') return 'bad';
  if (log.deal.rule != null && typeof log.deal.rule !== 'string') return 'bad';
  if (log.deal.modifier != null && typeof log.deal.modifier !== 'string') return 'bad';
  if (!nameList(log.names)) return 'bad';
  if (log.kind != null && !HOUSE_KINDS.has(log.kind)) return 'bad';
  if (log.hash != null && typeof log.hash !== 'string') return 'bad';
  if (!Array.isArray(log.actions) || log.actions.length > HOUSE_MAX_ACTIONS) return 'bad';
  for (let i = 0; i < log.actions.length; i += 1) {
    const row = log.actions[i];
    if (!isPlain(row) || typeof row.t !== 'string' || !HOUSE_INTENTS.has(row.t)) return 'bad';
    if (row.i != null && (typeof row.i !== 'string' || !HOUSE_ID.test(row.i))) return 'bad';
    if (row.a != null && (typeof row.a !== 'string' || !HOUSE_ID.test(row.a))) return 'bad';
    if (row.g != null && row.g !== 'face' && (typeof row.g !== 'string' || !HOUSE_ID.test(row.g))) return 'bad';
    if (row.toss != null && (!Array.isArray(row.toss) || row.toss.some((id) => typeof id !== 'string' || !HOUSE_ID.test(id)))) {
      return 'bad';
    }
  }
  return null;
}

function houseLine(event, names) {
  const you = names[0] || 'You';
  const them = names[1] || 'Them';
  const who = event.side === 'opponent' ? them : you;
  const card = event.card?.name || event.attacker?.name;
  switch (event.kind) {
    case 'play':
    case 'special':
    case 'spent':
      return card ? `${who} plays ${card}` : `${who} plays a card`;
    case 'hit':
      return `${event.attacker?.name || who} hits ${event.target?.name || 'a bear'}`;
    case 'face':
      return `${event.attacker?.name || who} hits ${event.side === 'player' ? them : you}`;
    case 'trap':
      return `${event.attacker?.name || who} hits a trap`;
    case 'draw':
      return event.side === 'player' && event.card?.name ? `Drew ${event.card.name}` : '';
    case 'fatigue':
      return `${who} is out of cards`;
    case 'rally':
      return `${you} rallies the table`;
    case 'end':
      return `${you} ends the turn`;
    case 'mulligan':
      return event.tossed > 0 ? `${them} tosses ${event.tossed}` : '';
    case 'turn':
      return `Round ${event.turn}`;
    default:
      return '';
  }
}

function houseFrame(state, names, log) {
  return {
    seats: {
      a: {
        name: names[0] || 'You',
        health: Math.max(0, state.player.hp),
        field: state.player.field,
        hand: state.player.hand,
        taunt: null,
      },
      b: {
        name: names[1] || 'Them',
        health: Math.max(0, state.opponent.hp),
        field: state.opponent.field,
        hand: [],
        deckCount: Array.isArray(state.opponent.deck) ? state.opponent.deck.length : 0,
        taunt: null,
      },
    },
    log,
  };
}

function houseSetupFrom(log) {
  const playerCards = houseCardsFrom(log.deal.player_ids);
  const opponentCards = houseCardsFrom(log.deal.opponent_ids);
  if (!playerCards || !opponentCards) return null;
  const nightly = log.deal.modifier
    ? MODIFIERS.find((row) => row.id === log.deal.modifier) || null
    : null;
  return {
    seed: log.seed,
    playerCards,
    opponentCards,
    difficulty: log.deal.difficulty || 'normal',
    ruleId: log.deal.rule || 'standard',
    nightly,
    engine: engineFromDeal(log.engine ?? log.deal.engine),
  };
}

/**
 * Pack a finished house fight the server dealt. Null when the deal cannot
 * be walked or the night is past the byte budget. Does not touch Pub Brawl
 * hashes, ENGINE_VERSION, or the house verifier.
 */
export function packHouseLog({
  seed, engine, deal, names = ['You', 'Them'], kind = 'house', actions = [],
}) {
  if (!deal || seed == null) return null;
  const log = {
    v: ENGINE_VERSION,
    walk: 'house',
    seed,
    engine: engineFromDeal(engine ?? deal.engine),
    deal: {
      player_ids: [...(deal.player_ids || [])],
      opponent_ids: [...(deal.opponent_ids || [])],
      difficulty: deal.difficulty || 'normal',
      rule: deal.rule || 'standard',
      modifier: deal.modifier || null,
    },
    names: [cleanName(names[0], 'You'), cleanName(names[1], 'Them')],
    kind: kind === 'ghost' ? 'ghost' : 'house',
    actions: Array.isArray(actions) ? actions.map((row) => ({ ...row })) : [],
    hash: '',
  };
  const problem = logProblem(log);
  if (problem) return null;
  const played = playHouseLog({ ...log, hash: null });
  if (!played.ok) return null;
  log.hash = played.hash;
  return logBytes(log) <= REPLAY_BYTE_BUDGET ? log : null;
}

/** Walk a stored house night into ReplayPlayer frames. */
export function playHouseLog(log) {
  const problem = logProblem(log);
  if (problem) return { ok: false, error: problem };
  if (log.board === 1) return playBoardLog(log);
  const setup = houseSetupFrom(log);
  if (!setup) return { ok: false, error: 'deck' };
  const names = [
    typeof log.names?.[0] === 'string' && log.names[0] ? log.names[0] : 'You',
    typeof log.names?.[1] === 'string' && log.names[1] ? log.names[1] : 'Them',
  ];
  let state = createHouseFight(setup);
  const lines = [];
  const frames = [houseFrame(state, names, lines)];
  const actions = log.actions || [];
  for (let i = 0; i < actions.length; i += 1) {
    const events = [];
    const step = applyHouseIntent(state, actions[i], events);
    if (!step.ok) return { ok: false, error: 'bad', frames };
    state = step.state;
    for (const event of events) {
      const line = houseLine(event, names);
      if (line) lines.push(line);
    }
    frames.push(houseFrame(state, names, [...lines]));
  }
  const hash = houseHash(state);
  if (log.hash && hash !== log.hash) return { ok: false, error: 'hash', frames, hash };
  return { ok: true, frames, hash, winner: state.winner };
}

// A fight the board dealt itself is stored as the tables that were shown.
// The walk reads those tables. It does not deal the fight again.
const BOARD_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const boardCardOk = (row) => row && (typeof row.id === 'number' || typeof row.id === 'string')
  && typeof row.i === 'string' && BOARD_ID.test(row.i)
  && HOUSE_CATALOG.has(String(row.id));
const boardMarkOk = (row) => row && typeof row.i === 'string' && BOARD_ID.test(row.i)
  && Number.isFinite(row.h);
const boardListOk = (list) => Array.isArray(list) && list.length <= REPLAY_DECK_MAX
  && list.every((id) => typeof id === 'string' && BOARD_ID.test(id));
const boardFieldOk = (list) => Array.isArray(list) && list.length <= 8
  && list.every((row) => boardCardOk(row) || boardMarkOk(row));

export function boardLogProblem(log) {
  if (log.board !== 1) return 'bad';
  if (!isPlain(log.open)) return 'bad';
  const open = log.open;
  if (!Number.isFinite(open.php) || !Number.isFinite(open.ohp)) return 'bad';
  if (!boardListOk(open.hand) || !boardListOk(open.deck) || !boardListOk(open.foeDeck)) return 'bad';
  if (!boardFieldOk(open.foeField)) return 'bad';
  if (!Array.isArray(open.cards) || open.cards.length < 1 || open.cards.length > REPLAY_DECK_MAX * 2) return 'bad';
  if (!open.cards.every(boardCardOk)) return 'deck';
  if (!Array.isArray(log.actions) || log.actions.length > HOUSE_MAX_ACTIONS) return 'bad';
  for (let i = 0; i < log.actions.length; i += 1) {
    const row = log.actions[i];
    if (!isPlain(row) || typeof row.t !== 'string' || row.t.length > 16) return 'bad';
    if (row.s !== 'a' && row.s !== 'b') return 'bad';
    if (!Number.isFinite(row.php) || !Number.isFinite(row.ohp)) return 'bad';
    if (row.hand != null && !boardListOk(row.hand)) return 'bad';
    if (row.deck != null && !boardListOk(row.deck)) return 'bad';
    if (row.pf != null && !boardFieldOk(row.pf)) return 'bad';
    if (row.of != null && !boardFieldOk(row.of)) return 'bad';
  }
  return null;
}

function dressBoard(row, known) {
  const id = row.id ?? known?.id;
  const base = HOUSE_CATALOG.get(String(id)) || {};
  return {
    ...base,
    id,
    instanceId: row.i,
    attack: row.a ?? known?.attack ?? base.attack,
    defense: row.d ?? known?.defense ?? base.defense,
    currentHp: row.h ?? known?.currentHp ?? base.defense,
  };
}

function boardFrame(names, php, ohp, hand, pf, of, lines) {
  return {
    seats: {
      a: { name: names[0] || 'You', health: Math.max(0, php), field: pf, hand, taunt: null },
      b: { name: names[1] || 'Them', health: Math.max(0, ohp), field: of, hand: [], deckCount: 0, taunt: null },
    },
    log: lines,
  };
}

function boardLine(step, names, cards) {
  const who = step.s === 'b' ? (names[1] || 'Them') : (names[0] || 'You');
  const named = (id) => cards.get(id)?.name || '';
  if (step.t === 'play') return `${who} plays ${named(step.i) || 'a card'}`.trim();
  if (step.t === 'attack' && step.g === 'face') {
    return `${named(step.a) || who} hits ${step.s === 'a' ? (names[1] || 'Them') : (names[0] || 'You')}`;
  }
  if (step.t === 'attack') return `${named(step.a) || who} hits ${named(step.g) || 'a bear'}`;
  if (step.t === 'rally') return `${names[0] || 'You'} rallies the table`;
  if (step.t === 'end') return `${who} ends the turn`;
  if (step.t === 'mulligan') return 'The hand is kept';
  if (step.t === 'concede') return `${names[0] || 'You'} conceded`;
  return '';
}

export function playBoardLog(log) {
  const problem = boardLogProblem(log);
  if (problem) return { ok: false, error: problem };
  const names = [
    typeof log.names?.[0] === 'string' && log.names[0] ? log.names[0] : 'You',
    typeof log.names?.[1] === 'string' && log.names[1] ? log.names[1] : 'Them',
  ];
  const cards = new Map(log.open.cards.map((row) => [row.i, dressBoard(row)]));
  const handOf = (ids) => ids.map((id) => cards.get(id)).filter(Boolean);
  const fieldOf = (rows) => rows.map((row) => {
    const dressed = dressBoard(row, cards.get(row.i));
    cards.set(row.i, dressed);
    return dressed;
  });
  const lines = [];
  let hand = log.open.hand;
  let pf = [];
  let of = log.open.foeField;
  const frames = [boardFrame(
    names, log.open.php, log.open.ohp, handOf(hand), [], fieldOf(of), lines,
  )];
  let php = log.open.php;
  let ohp = log.open.ohp;
  let winner = null;
  for (let i = 0; i < log.actions.length; i += 1) {
    const step = log.actions[i];
    if (step.hand) hand = step.hand;
    if (step.pf) pf = step.pf;
    if (step.of) of = step.of;
    php = step.php;
    ohp = step.ohp;
    const line = boardLine(step, names, cards);
    if (line) lines.push(line);
    frames.push(boardFrame(names, php, ohp, handOf(hand), fieldOf(pf), fieldOf(of), [...lines]));
    if (step.t === 'concede' || php <= 0) winner = 'opponent';
    else if (ohp <= 0) winner = 'player';
  }
  if (!winner && (php <= 0 || ohp <= 0)) winner = php <= 0 ? 'opponent' : 'player';
  const hash = hashString(JSON.stringify({
    php, ohp, winner, names,
    pf: pf.map((row) => row.i),
    of: of.map((row) => row.i),
  }));
  if (log.hash && hash !== log.hash) return { ok: false, error: 'hash', frames, hash };
  return { ok: true, frames, hash, winner };
}
