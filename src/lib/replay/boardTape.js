// A house fight the board dealt itself is played on the board's own rules.
// The replay is the table those rules left, not a second deal: the opening,
// then each move with the health and the bears that were on the table after
// it. Walking it does not re-roll a mulligan, a coin, or Chuck's aim, so the
// night watched back is the night that was played. The live fight is not
// driven from this record.

import { ENGINE_VERSION } from '../combat/engine.js';
import { HOUSE_MAX_ACTIONS } from '../houseBattle.js';
import { logBytes, playBoardLog, REPLAY_BYTE_BUDGET } from './codec.js';

let tape = null;

const slim = (card) => ({
  id: card.id,
  i: card.instanceId,
  a: card.attack ?? 0,
  d: card.defense ?? 0,
  h: card.currentHp ?? card.defense ?? 0,
});

const mark = (card) => ({
  i: card.instanceId,
  h: card.currentHp ?? card.defense ?? 0,
  a: card.attack ?? 0,
  ...(card.moveUsed ? { u: 1 } : {}),
});

const sameIds = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);
const sameMarks = (a, b) => a.length === b.length && a.every((row, i) => (
  row.i === b[i].i && row.h === b[i].h && row.a === b[i].a && (row.u || 0) === (b[i].u || 0)
));

const idsOf = (cards) => (cards || []).map((card) => card.instanceId);

function rememberCards(into, cards) {
  for (const card of cards || []) {
    if (!card?.instanceId || into.has(card.instanceId)) continue;
    into.set(card.instanceId, slim(card));
  }
}

/** Start a board-dealt night. Cards are the ones the table was dealt. */
export function beginBoardTape(opening) {
  if (!opening) {
    tape = null;
    return;
  }
  const cards = new Map();
  rememberCards(cards, opening.hand);
  rememberCards(cards, opening.deck);
  rememberCards(cards, opening.foeField);
  rememberCards(cards, opening.foeDeck);
  tape = {
    open: {
      php: opening.php,
      ohp: opening.ohp,
      energy: opening.energy,
      hand: idsOf(opening.hand),
      deck: idsOf(opening.deck),
      foeField: (opening.foeField || []).map(slim),
      foeDeck: idsOf(opening.foeDeck),
      cards: [...cards.values()],
    },
    cards,
    steps: [],
    table: {
      php: opening.php,
      ohp: opening.ohp,
      hand: opening.hand || [],
      deck: opening.deck || [],
      foeDeck: opening.foeDeck || [],
      pf: [],
      of: opening.foeField || [],
    },
  };
}

/** The table as it stands, so the next note can snapshot what the player saw. */
export function seeBoard(table) {
  if (!tape || !table) return;
  const next = { ...tape.table };
  for (const [key, value] of Object.entries(table)) {
    if (value !== undefined) next[key] = value;
  }
  tape.table = next;
  rememberCards(tape.cards, next.hand);
  rememberCards(tape.cards, next.deck);
  rememberCards(tape.cards, next.pf);
  rememberCards(tape.cards, next.of);
  rememberCards(tape.cards, next.foeDeck);
}

export function noteBoard(step) {
  if (!tape || !step?.t) return;
  const table = tape.table;
  const hand = idsOf(table.hand);
  const deck = idsOf(table.deck);
  const foeDeck = idsOf(table.foeDeck);
  const pf = (table.pf || []).map(mark);
  const of = (table.of || []).map(mark);
  const prev = tape.seen || {
    hand: tape.open.hand, deck: tape.open.deck, foeDeck: tape.open.foeDeck, pf: [], of: tape.open.foeField.map(mark),
  };
  const row = {
    t: step.t,
    s: step.s || 'a',
    ...(step.i ? { i: step.i } : {}),
    ...(step.a ? { a: step.a } : {}),
    ...(step.g ? { g: step.g } : {}),
    ...(step.n ? { n: step.n } : {}),
    php: table.php,
    ohp: table.ohp,
  };
  // Only what changed is stored. A full table on every step does not fit
  // the save budget of an ordinary fight.
  if (!sameIds(prev.hand, hand)) row.hand = hand;
  if (!sameIds(prev.deck, deck)) row.deck = deck;
  if (!sameIds(prev.foeDeck, foeDeck)) row.fd = foeDeck;
  if (!sameMarks(prev.pf, pf)) row.pf = pf;
  if (!sameMarks(prev.of, of)) row.of = of;
  tape.steps.push(row);
  tape.seen = { hand, deck, foeDeck, pf, of };
}

export function takeBoardTape() {
  const current = tape;
  tape = null;
  return current;
}

const uniqueIds = (ids) => {
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    if (id == null || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
};

/** Pack the night the board just finished. Null when it cannot be stored. */
export function packBoardTape(raw, { names = ['You', 'Them'], kind = 'house', deal = null } = {}) {
  if (!raw?.open || !Array.isArray(raw.steps)) return null;
  const playerIds = uniqueIds([
    ...raw.open.cards.filter((row) => String(row.i).startsWith('p-')).map((row) => row.id),
  ]);
  const opponentIds = uniqueIds([
    ...raw.open.foeField.map((row) => row.id),
    ...raw.open.cards.filter((row) => !String(row.i).startsWith('p-')).map((row) => row.id),
  ]);
  const log = {
    v: ENGINE_VERSION,
    walk: 'house',
    board: 1,
    seed: 1,
    deal: deal || {
      player_ids: playerIds.length ? playerIds : raw.open.cards.slice(0, 1).map((row) => row.id),
      opponent_ids: opponentIds.length ? opponentIds : raw.open.foeField.map((row) => row.id),
      difficulty: 'easy',
      rule: 'standard',
      modifier: null,
    },
    names: [names[0] || 'You', names[1] || 'Them'],
    kind: kind === 'ghost' ? 'ghost' : 'house',
    open: { ...raw.open, cards: [...raw.cards.values()] },
    actions: raw.steps.map((row) => ({ ...row })),
    hash: '',
  };
  if (!log.deal.player_ids?.length || !log.deal.opponent_ids?.length) return null;
  return fitBoardLog(log);
}

// replay_put measures Postgres jsonb text, which prints a space after every
// colon and comma. Compact JSON can fit the client budget and still be refused.
function storedBytes(log) {
  const text = JSON.stringify(log || {});
  let extra = 0;
  let inStr = false;
  let esc = false;
  for (const ch of text) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === ':' || ch === ',') extra += 1;
  }
  return text.length + extra;
}

function fitsSave(log) {
  return logBytes(log) <= REPLAY_BYTE_BUDGET && storedBytes(log) <= REPLAY_BYTE_BUDGET;
}

// A long night can outgrow the save. Drop middle beats and fold their tables
// into the next kept beat, so the opening, the last table and the outcome stay.
function fitBoardLog(log) {
  const actions = log.actions.map((row) => ({ ...row }));
  const packed = () => {
    const next = { ...log, actions: actions.map((row) => ({ ...row })), hash: '' };
    const played = playBoardLog({ ...next, hash: null });
    if (!played.ok) return null;
    next.hash = played.hash;
    return next;
  };
  const dropMiddle = () => {
    const drop = Math.min(actions.length - 2, Math.max(0, Math.floor(actions.length / 2)));
    const gone = actions[drop];
    const next = actions[drop + 1];
    if (next) {
      for (const key of ['hand', 'deck', 'fd', 'pf', 'of']) {
        if (next[key] == null && gone[key] != null) next[key] = gone[key];
      }
    }
    actions.splice(drop, 1);
  };
  // The walk refuses more than HOUSE_MAX_ACTIONS, so thin before the first walk.
  while (actions.length > HOUSE_MAX_ACTIONS) dropMiddle();
  let kept = packed();
  if (!kept) return null;
  while (!fitsSave(kept) && actions.length > 1) {
    dropMiddle();
    kept = packed();
    if (!kept) return null;
  }
  return fitsSave(kept) ? kept : null;
}
