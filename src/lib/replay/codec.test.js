import { describe, expect, it } from 'vitest';
import { COMBAT_CATALOG } from '../combat/catalog.js';
import { createMatch, applyIntent, stateHash } from '../combat/engine.js';
import { cardsFor } from '../pvp/decks.js';
import {
  ENGINE_VERSION, REPLAY_BYTE_BUDGET, REPLAY_DECK_MAX, logBytes, logProblem, packLog, playLog,
  setupFrom, validLogShape,
} from './codec.js';
import { compileTape } from './houseTape.js';

const ids = [1, 2, 3, 4, 5, 6, 30, 40, 41, 42];

function scripted(seed, extra = []) {
  const deckA = cardsFor(ids);
  const deckB = cardsFor(ids);
  let state = createMatch({
    seed, deckA, deckB, nameA: 'Ada', nameB: 'Bea', first: 'a',
    rules: { id: 'standard', hp: 0, energy: 0, damage: 0 },
  });
  const actions = [];
  const push = (seat, intent, server = false) => {
    const next = applyIntent(state, { seat, intent, server });
    expect(next.ok, next.error).toBe(true);
    state = next.state;
    actions.push({ seat, intent, server });
  };
  push('a', { type: 'mulligan', toss: [] });
  push('b', { type: 'mulligan', toss: [] });
  const play = (seat) => {
    const card = state.seats[seat].hand.find((row) => row.type === 'action' && row.cost <= state.seats[seat].energy);
    if (!card) return false;
    push(seat, { type: 'play', instanceId: card.instanceId });
    return true;
  };
  play('a');
  push('a', { type: 'end' });
  play('b');
  push('b', { type: 'end' });
  for (const step of extra) step(state, push);
  return { seed, deckA, deckB, actions, state };
}

describe('match replays', () => {
  it('rebuilds the stored final state for many seeds', () => {
    for (let seed = 1; seed <= 24; seed += 1) {
      const played = scripted(seed);
      const log = packLog({
        seed, deckA: played.deckA, deckB: played.deckB,
        rules: { id: 'standard', hp: 0, energy: 0, damage: 0 },
        names: ['Ada', 'Bea'], kind: 'pvp', actions: played.actions,
      });
      expect(log, `seed ${seed}`).toBeTruthy();
      expect(log.v).toBe(ENGINE_VERSION);
      const again = playLog(log);
      expect(again.ok, again.error).toBe(true);
      expect(again.hash).toBe(log.hash);
      expect(again.hash).toBe(stateHash(played.state));
      expect(again.frames.length).toBe(played.actions.length + 1);
    }
  });

  it('stays inside a few kilobytes, and flags a foreign engine version', () => {
    const sizes = [];
    for (let seed = 1; seed <= 12; seed += 1) {
      const played = scripted(seed);
      const log = packLog({
        seed, deckA: played.deckA, deckB: played.deckB,
        rules: { id: 'standard', hp: 0, energy: 0, damage: 0 },
        names: ['Ada', 'Bea'], actions: played.actions,
      });
      sizes.push(logBytes(log));
      expect(logBytes(log)).toBeLessThanOrEqual(REPLAY_BYTE_BUDGET);
    }
    const average = Math.round(sizes.reduce((sum, n) => sum + n, 0) / sizes.length);
    expect(average).toBeGreaterThan(80);
    expect(average).toBeLessThan(2500);
    const deckA = cardsFor(ids);
    const deckB = cardsFor(ids);
    const rules = { id: 'standard', hp: 0, energy: 0, damage: 0 };
    let state = createMatch({ seed: 1, deckA, deckB, nameA: 'Ada', nameB: 'Bea', rules, first: 'a' });
    const actions = [];
    const push = (seat, intent) => {
      const next = applyIntent(state, { seat, intent });
      if (!next.ok) return false;
      state = next.state;
      actions.push({ seat, intent });
      return true;
    };
    push('a', { type: 'mulligan', toss: [] });
    push('b', { type: 'mulligan', toss: [] });
    for (let i = 0; i < 80 && state.reason !== 'fatigue'; i += 1) {
      if (!push(state.turn, { type: 'end' })) break;
    }
    const fatigue = packLog({
      seed: 1, deckA, deckB, rules, names: ['Ada', 'Bea'], kind: 'pvp', actions,
    });
    expect(fatigue).toBeTruthy();
    expect(logBytes(fatigue)).toBeLessThan(REPLAY_BYTE_BUDGET);
    expect(playLog(fatigue).hash).toBe(fatigue.hash);
    const foreign = playLog({ v: ENGINE_VERSION + 9, a: ids, b: ids, seed: 1, intents: [] });
    expect(foreign.ok).toBe(false);
    expect(foreign.error).toBe('incompatible');
  });

  it('keeps a house tape that the engine can walk again', () => {
    const log = compileTape({
      kind: 'house',
      seed: 3,
      deckA: ids,
      deckB: ids,
      names: ['Ada', 'Chuck'],
      rules: { id: 'standard', hp: 0, energy: 0, damage: 0 },
      notes: [
        { s: 'a', t: 'play', c: ids[0] },
        { s: 'a', t: 'end' },
      ],
    });
    expect(log).toBeTruthy();
    expect(log.kind).toBe('house');
    const again = playLog(log);
    expect(again.ok).toBe(true);
    expect(again.hash).toBe(log.hash);
  });
});

// The log is a stranger's JSON by the time the replay function reads it. The
// engine believes what it is handed (a deck of twenty thousand ids was twenty
// thousand stamped cards, an `intents` that was a string threw), so a log is
// looked at, size first, before it is walked.
describe('a log from a stranger', () => {
  const rules = { id: 'standard', hp: 0, energy: 0, damage: 0 };
  const good = () => {
    const played = scripted(5);
    return packLog({
      seed: 5, deckA: played.deckA, deckB: played.deckB, rules,
      names: ['Ada', 'Bea'], kind: 'house', actions: played.actions,
    });
  };
  const emotes = (n) => Array.from({ length: n }, (_, i) => ({
    seat: i % 2 ? 'b' : 'a', intent: { type: 'emote', tauntId: 1 + (i % 8) },
  }));
  const keeps = [
    { seat: 'a', intent: { type: 'mulligan', toss: [] } },
    { seat: 'b', intent: { type: 'mulligan', toss: [] } },
  ];

  it('lets through everything the game writes', () => {
    for (let seed = 1; seed <= 24; seed += 1) {
      const played = scripted(seed);
      const log = packLog({
        seed, deckA: played.deckA, deckB: played.deckB, rules,
        names: ['Ada', 'Bea'], kind: 'pvp', actions: played.actions,
      });
      expect(logProblem(log), `seed ${seed}`).toBeNull();
      expect(validLogShape(log)).toBe(true);
    }
    const tape = compileTape({
      kind: 'ghost', seed: 3, deckA: ids, deckB: ids, names: ['Ada', 'Chuck'], rules,
      notes: [{ s: 'a', t: 'play', c: ids[0] }, { s: 'a', t: 'end' }],
    });
    expect(validLogShape(tape)).toBe(true);
  });

  it('knows every card id the catalog can put in a deck', () => {
    const log = good();
    for (const card of COMBAT_CATALOG) {
      expect(logProblem({ ...log, a: [card.id] }), String(card.id)).toBeNull();
    }
    const full = COMBAT_CATALOG.slice(0, REPLAY_DECK_MAX).map((card) => card.id);
    expect(logProblem({ ...log, a: full, b: full })).toBeNull();
  });

  it('answers a non-object with bad, and says what is wrong with the rest', () => {
    for (const value of [null, undefined, [], 'log', 5, true]) {
      expect(logProblem(value), String(value)).toBe('bad');
      expect(validLogShape(value)).toBe(false);
    }
    const log = good();
    expect(logProblem({ ...log, v: ENGINE_VERSION + 1 })).toBe('incompatible');
    for (const v of ['1', 1.5, null, undefined]) {
      expect(logProblem({ ...log, v }), String(v)).toBe('bad');
    }
  });

  it('measures the text before it looks into anything', () => {
    const log = good();
    const ids5000 = Array.from({ length: 5000 }, (_, i) => ids[i % ids.length]);
    expect(logProblem({ ...log, a: ids5000 })).toBe('size');
    expect(logProblem({ ...log, a: Array.from({ length: 20000 }, () => 1) })).toBe('size');
    expect(logProblem({ ...log, intents: Array.from({ length: 4000 }, () => ({ s: 'a', t: 'emote', e: 1 })) })).toBe('size');
    // Whatever it is, it is not walked: the size answer comes before the
    // fields are read, so a log that is not even an object of lists is 'size'.
    expect(logProblem({ v: 1, a: 'x'.repeat(REPLAY_BYTE_BUDGET) })).toBe('size');
  });

  it('answers a log nested too deep to print as size, not as a thrown error', () => {
    // What JSON.parse hands the function for a request body of brackets:
    // parsing is not recursive and printing the result back is.
    const depth = 100000;
    const nested = JSON.parse(`${'['.repeat(depth)}${']'.repeat(depth)}`);
    expect(() => JSON.stringify(nested)).toThrow(RangeError);
    expect(logProblem({ ...good(), a: nested })).toBe('size');
    expect(validLogShape({ ...good(), intents: nested })).toBe(false);
  });

  it('refuses decks that are not a short list of card ids', () => {
    const log = good();
    for (const deck of [
      [], 'abcd', 12345678, { length: 20000 }, { 0: 1 }, null, [null], [{ id: 1 }], [[1]], [1.5], ['<b>'],
      ['has space'], [''], ['x'.repeat(41)], Array.from({ length: REPLAY_DECK_MAX + 1 }, () => 1),
    ]) {
      expect(logProblem({ ...log, a: deck }), JSON.stringify(deck)).toBe('bad');
      expect(logProblem({ ...log, b: deck }), JSON.stringify(deck)).toBe('bad');
    }
  });

  it('refuses intents that are not a list of rows the engine could read', () => {
    const log = good();
    for (const intents of ['x', {}, null, 5, undefined]) {
      expect(logProblem({ ...log, intents }), String(intents)).toBe('bad');
    }
    for (const row of [null, 'x', 5, [], { s: 'c', t: 'end' }, { s: 'a' }, { t: 'end' }, { s: 'a', t: 5 }, { s: 'a', t: 'x'.repeat(17) }]) {
      expect(logProblem({ ...log, intents: [row] }), JSON.stringify(row)).toBe('bad');
    }
  });

  it('wants two names the bar would print, as they stand', () => {
    const log = good();
    for (const names of [
      'oops', 5, {}, null, undefined, [], ['Ada'], ['Ada', 'Bea', 'Cy'], [1, 2], ['Ada', {}], [['Ada'], 'Bea'],
      ['A', 'Bea'], ['x'.repeat(25), 'Bea'], ['x'.repeat(100), 'Bea'], ['Ada <b>', 'Bea'], ['Caf\u00e9', 'Bea'],
      [' Ada', 'Bea'], ['Ada', 'Bea '], ['', 'Bea'],
    ]) {
      expect(logProblem({ ...log, names }), JSON.stringify(names)).toBe('bad');
    }
    expect(logProblem({ ...log, names: ['Ada_9', 'Bea.?!-'] })).toBeNull();
    expect(logProblem({ ...log, names: ['x'.repeat(24), 'Bea'] })).toBeNull();
  });

  it('refuses the rest of what a row could carry that the database or the engine would trip on', () => {
    const log = good();
    for (const patch of [
      { kind: 'tournament' }, { kind: 5 }, { kind: {} }, { rules: 'standard' }, { rules: [] }, { seed: 'x' },
      { seed: null }, { first: 'c' }, { order: 2 }, { hash: 5 },
    ]) {
      expect(logProblem({ ...log, ...patch }), JSON.stringify(patch)).toBe('bad');
    }
    const { kind, hash, ...bare } = log;
    expect(logProblem(bare), 'kind and hash are optional').toBeNull();
    expect(kind).toBe('house');
    expect(hash).toBeTruthy();
  });

  it('walks the largest log it lets through quickly', () => {
    // Two full decks and as many of the cheapest legal intent (an emote costs
    // a clone of the whole state and 27 bytes) as the budget leaves room for.
    const deck = cardsFor(COMBAT_CATALOG.slice(0, REPLAY_DECK_MAX).map((card) => card.id));
    const pack = (n) => packLog({
      seed: 7, deckA: deck, deckB: deck, rules, names: ['Ada', 'Bea'], kind: 'pvp', actions: [...keeps, ...emotes(n)],
    });
    let low = 0;
    let high = 600;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (pack(mid)) low = mid; else high = mid - 1;
    }
    const worst = pack(low);
    expect(low).toBeGreaterThan(200);
    expect(logBytes(worst)).toBeGreaterThan(REPLAY_BYTE_BUDGET - 60);
    expect(logProblem(worst)).toBeNull();
    const started = performance.now();
    const walked = playLog(worst);
    const took = performance.now() - started;
    expect(walked.ok, walked.error).toBe(true);
    expect(walked.hash).toBe(worst.hash);
    // About 30 ms here. The bound is for a loaded machine. Every intent costs a
    // clone of the whole state, which is why the deck is capped: before this
    // a 45 kB log (a deck of twenty thousand ids and a hundred emotes) held
    // the walk for 2.4 s, and three hundred emotes for 6.7 s.
    expect(took).toBeLessThan(1500);
  });

  it('draws a stored name as text, whatever the row holds', () => {
    const log = good();
    const odd = { ...log, names: [{ x: 1 }, 5], hash: undefined };
    const setup = setupFrom(odd);
    expect(setup.nameA).toBe('You');
    expect(setup.nameB).toBe('Them');
    const walked = playLog(odd);
    expect(walked.ok, walked.error).toBe(true);
    expect(typeof walked.frames[0].seats.a.name).toBe('string');
    expect(typeof walked.frames[0].seats.b.name).toBe('string');
    expect(setupFrom({ ...log, names: ['Ada', 'Bea'] }).nameB).toBe('Bea');
  });

  it('cuts the player\'s own nickname down to one the save will take', () => {
    const tape = (name) => compileTape({
      kind: 'house', seed: 3, deckA: ids, deckB: ids, names: [name, 'Chuck'], rules,
      notes: [{ s: 'a', t: 'play', c: ids[0] }, { s: 'a', t: 'end' }],
    });
    for (const [typed, kept] of [
      ['Ada', 'Ada'], [' Ada ', 'Ada'], ['Caf\u00e9 Bear', 'You'], ['\u{1F43B} Teddy', 'You'],
      ['x'.repeat(30), 'You'], ['<i>Ada</i>', 'You'], ['A', 'You'], ['', 'You'], [undefined, 'You'],
    ]) {
      const log = tape(typed);
      expect(log, JSON.stringify(typed)).toBeTruthy();
      expect(log.names, JSON.stringify(typed)).toEqual([kept, 'Chuck']);
      expect(validLogShape(log), JSON.stringify(typed)).toBe(true);
      // The seat names are in the hash, so the log still walks to it.
      const walked = playLog(log);
      expect(walked.ok, `${typed}: ${walked.error}`).toBe(true);
      expect(walked.hash).toBe(log.hash);
    }
  });
});
