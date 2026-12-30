// A house or ghost fight is not dealt by the live engine. This writes down
// what each side did, in deck order, and turns it into a log the live engine
// can walk, or into nothing: a move that engine refuses means it would show a
// different fight from there on, and no replay is better than a wrong one.

import { applyIntent, createMatch } from '../combat/engine.js';
import { cardsFor } from '../pvp/decks.js';
import { cleanName, packLog } from './codec.js';

let tape = null;

export function beginHouseTape({ kind, seed, deckA, deckB, names, rules }) {
  tape = {
    kind: kind === 'ghost' ? 'ghost' : 'house',
    seed: seed || 1,
    deckA: deckA || [],
    deckB: deckB || [],
    names: names || ['You', 'Them'],
    rules: rules || { id: 'standard', hp: 0, energy: 0, damage: 0 },
    notes: [],
  };
}

export function noteHouse(seat, note) {
  if (!tape || (seat !== 'a' && seat !== 'b') || !note) return;
  tape.notes.push({ s: seat, ...note });
}

// Hands the recording over and keeps nothing. The board asks when a fight is
// finished, and again at every deal, to drop one whose fight never was.
export function takeHouseTape() {
  const current = tape;
  tape = null;
  return current;
}

function firstOf(list, cardId) {
  return list.find((card) => card.id === cardId) || null;
}

function keep(state, seat) {
  return applyIntent(state, { seat, intent: { type: 'mulligan', toss: [] } });
}

/** Turn a house tape into a log the engine walks move for move, or null. */
export function compileTape(raw) {
  if (!raw) return null;
  const deckA = cardsFor(raw.deckA);
  const deckB = cardsFor(raw.deckB);
  if (!deckA || !deckB) return null;
  // The seat names are hashed into the state and stored in the log, and the
  // bar keeps only names it would print. The player's own nickname is free
  // text, so it is cut down here (Jose for José, the seat's default when
  // nothing printable is left), before anything is dealt or hashed, and the
  // replay function has nothing of it left to change.
  const names = [cleanName(raw.names?.[0], 'You'), cleanName(raw.names?.[1], 'Them')];
  let state = createMatch({
    seed: raw.seed,
    deckA,
    deckB,
    nameA: names[0],
    nameB: names[1],
    rules: raw.rules,
    first: 'a',
    preserveOrder: true,
  });
  const actions = [];
  const keptA = keep(state, 'a');
  if (!keptA.ok) return null;
  state = keptA.state;
  actions.push({ seat: 'a', intent: { type: 'mulligan', toss: [] } });
  const keptB = keep(state, 'b');
  if (!keptB.ok) return null;
  state = keptB.state;
  actions.push({ seat: 'b', intent: { type: 'mulligan', toss: [] } });

  for (const note of raw.notes) {
    const seat = note.s;
    let intent = null;
    if (note.t === 'end') intent = { type: 'end' };
    else if (note.t === 'move') {
      const card = firstOf(state.seats[seat].field, note.c);
      if (card) intent = { type: 'move', instanceId: card.instanceId };
    } else if (note.t === 'play') {
      const card = firstOf(state.seats[seat].hand, note.c);
      if (card) intent = { type: 'play', instanceId: card.instanceId };
    } else if (note.t === 'face') {
      const card = firstOf(state.seats[seat].field, note.c);
      if (card) intent = { type: 'attack', attackerId: card.instanceId, targetId: 'face' };
    } else if (note.t === 'hit') {
      const card = firstOf(state.seats[seat].field, note.c);
      const foe = seat === 'a' ? 'b' : 'a';
      const target = firstOf(state.seats[foe].field, note.g);
      if (card && target) {
        intent = { type: 'attack', attackerId: card.instanceId, targetId: target.instanceId };
      }
    }
    if (!intent) return null;
    const next = applyIntent(state, { seat, intent });
    if (!next.ok) return null;
    state = next.state;
    actions.push({ seat, intent });
  }
  return packLog({
    seed: raw.seed,
    deckA,
    deckB,
    rules: raw.rules,
    first: 'a',
    names,
    kind: raw.kind,
    actions,
    preserveOrder: true,
  });
}
