// A house fight the board dealt itself is played on the board's own rules.
// The replay is the table those rules left, not a second deal: the opening,
// then each move with the health and the bears that were on the table after
// it. Walking it does not re-roll a mulligan, a coin, or Chuck's aim, so the
// night watched back is the night that was played. The live fight is not
// driven from this record.

import { ENGINE_VERSION } from '../combat/engine.js';
import { playBoardLog } from './codec.js';

let tape = null;

const slim = (card) => ({
  id: card.id,
  i: card.instanceId,
  a: card.attack ?? 0,
  d: card.defense ?? 0,
  h: card.currentHp ?? card.defense ?? 0,
});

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
      pf: [],
      of: opening.foeField || [],
    },
  };
}

/** The table as it stands, so the next note can snapshot what the player saw. */
export function seeBoard(table) {
  if (!tape || !table) return;
  tape.table = { ...tape.table, ...table };
  rememberCards(tape.cards, table.hand);
  rememberCards(tape.cards, table.deck);
  rememberCards(tape.cards, table.pf);
  rememberCards(tape.cards, table.of);
}

export function noteBoard(step) {
  if (!tape || !step?.t) return;
  const table = tape.table;
  tape.steps.push({
    t: step.t,
    s: step.s || 'a',
    ...(step.i ? { i: step.i } : {}),
    ...(step.a ? { a: step.a } : {}),
    ...(step.g ? { g: step.g } : {}),
    php: table.php,
    ohp: table.ohp,
    hand: idsOf(table.hand),
    deck: idsOf(table.deck),
    pf: (table.pf || []).map(slim),
    of: (table.of || []).map(slim),
  });
}

export function takeBoardTape() {
  const raw = tape;
  tape = null;
  return raw;
}

/** Pack the night the board just finished. Null when it cannot be stored. */
export function packBoardTape(raw, { names = ['You', 'Them'], kind = 'house', deal = null } = {}) {
  if (!raw?.open || !Array.isArray(raw.steps)) return null;
  const playerIds = [...new Set(raw.open.cards.filter((row) => String(row.i).startsWith('p-')).map((row) => row.id))];
  const opponentIds = [...new Set([
    ...raw.open.foeField.map((row) => row.id),
    ...raw.open.cards.filter((row) => !String(row.i).startsWith('p-')).map((row) => row.id),
  ])];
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
  const played = playBoardLog({ ...log, hash: null });
  if (!played.ok) return null;
  log.hash = played.hash;
  return JSON.stringify(log).length <= 8192 ? log : null;
}
