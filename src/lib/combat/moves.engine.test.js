import { describe, expect, it } from 'vitest';
import { STARTER_IDS } from '../../../supabase/functions/_shared/pvpOwnership.js';
import { intentForStore } from '../pvp/authority.js';
import { cardsFor } from '../pvp/decks.js';
import { actionsFrom, logProblem, packLog, playLog } from '../replay/codec.js';
import { MOVE_BOOK, moveFor } from '../moves.js';
import { COMBAT_CATALOG } from './catalog.js';
import { applyIntent, createMatch, legalIntents, matchRules, pvpRules, stateHash } from './engine.js';
import { nextRandom } from './rng.js';

// Pub Brawl with every bear's own move in it, and the matches and tapes from
// before there were any.

const bears = COMBAT_CATALOG.filter((card) => card.type === 'action');
const starters = cardsFor([...STARTER_IDS]);

const deckFrom = (rng, pool, size = 10) => {
  const deck = [];
  let state = rng;
  while (deck.length < size) {
    const roll = nextRandom(state);
    state = roll.state;
    deck.push(pool[Math.floor(roll.value * pool.length)]);
  }
  return { deck, rng: state };
};

const deal = (seed, rules = matchRules(null), pool = bears) => {
  const a = deckFrom(seed * 7919 + 1, pool);
  const b = deckFrom(a.rng, pool);
  return { seed, deckA: a.deck, deckB: b.deck, nameA: 'Ann', nameB: 'Bob', rules, first: seed % 2 ? 'a' : 'b' };
};

/** Every legal thing a seat could do now, as the intents it would send. */
const choices = (state, seat) => {
  const legal = legalIntents(state, seat);
  if (legal.mulligan) return [{ type: 'mulligan', toss: [] }];
  return [
    ...legal.play.map((instanceId) => ({ type: 'play', instanceId })),
    ...legal.attackers.flatMap(({ id, targets }) => targets.map((targetId) => ({ type: 'attack', attackerId: id, targetId }))),
    ...legal.moves.map((instanceId) => ({ type: 'move', instanceId })),
    ...(legal.rally ? [{ type: 'rally' }] : []),
  ];
};

const playOut = (setup) => {
  let state = createMatch(setup);
  let rng = setup.seed + 99;
  const actions = [];
  const seen = { move: 0 };
  for (let step = 0; step < 600 && state.phase !== 'over'; step += 1) {
    const seat = state.phase === 'mulligan' ? (state.mulligan.a ? 'b' : 'a') : state.turn;
    const options = choices(state, seat);
    const roll = nextRandom(rng);
    rng = roll.state;
    const intent = options.length && roll.value < 0.92
      ? options[Math.floor(roll.value * 1000) % options.length]
      : { type: 'end' };
    const next = applyIntent(state, { seat, intent: options[0]?.type === 'mulligan' ? options[0] : intent });
    expect(next.ok, `${setup.seed}/${step}: ${JSON.stringify(intent)} ${next.error}`).toBe(true);
    if (intent.type === 'move') seen.move += 1;
    actions.push({ seat, intent: options[0]?.type === 'mulligan' ? options[0] : intent });
    state = next.state;
    for (const side of [state.seats.a, state.seats.b]) {
      expect(side.health).toBeLessThanOrEqual(side.maxHealth);
      expect(side.energy).toBeGreaterThanOrEqual(0);
      expect(side.energy).toBeLessThanOrEqual(10);
      expect(side.hand.length).toBeLessThanOrEqual(10);
      for (const card of side.field.filter((c) => c.type === 'action')) {
        expect(card.currentHp).toBeGreaterThan(0);
        expect(card.attack).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(card.attack + card.currentHp + card.defense)).toBe(true);
      }
    }
  }
  return { state, actions, seen };
};

describe('a match with moves', () => {
  it('stamps every bear and nothing else', () => {
    const state = createMatch(deal(3, matchRules(null), COMBAT_CATALOG));
    const cards = ['a', 'b'].flatMap((seat) => [...state.seats[seat].hand, ...state.seats[seat].deck]);
    expect(cards.some((card) => card.type !== 'action')).toBe(true);
    for (const card of cards) expect(card.move).toBe(moveFor(card) ? String(card.id) : undefined);
    expect(state.rules.moves).toBe(MOVE_BOOK);
  });

  it('plays whole matches on nothing but what it says is legal, and a tape walks them again', () => {
    let pressed = 0;
    let taped = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const setup = deal(seed);
      const { state, actions, seen } = playOut(setup);
      pressed += seen.move;
      const log = packLog({ ...setup, names: [setup.nameA, setup.nameB], actions });
      // A match that rambles past the budget keeps no tape, as before.
      if (!log) continue;
      taped += 1;
      expect(logProblem(log)).toBe(null);
      const film = playLog(JSON.parse(JSON.stringify(log)));
      expect(film.ok).toBe(true);
      expect(film.hash).toBe(stateHash(state));
      expect(actionsFrom(log)).toHaveLength(actions.length);
    }
    expect(pressed).toBeGreaterThan(50);
    expect(taped).toBeGreaterThan(40);
  }, 30_000);

  it('tells a seat which moves it can press, and refuses the rest in words the table has', () => {
    const base = createMatch({ ...deal(1), first: 'a' });
    let state = applyIntent(applyIntent(base, { seat: 'a', intent: { type: 'mulligan', toss: [] } }).state, { seat: 'b', intent: { type: 'mulligan', toss: [] } }).state;
    const presser = bears.find((card) => moveFor(card).cost && moveFor(card).do.some((row) => row[0] === 'heal'));
    const { cost, once, do: does } = moveFor(presser);
    const back = does.find((row) => row[0] === 'heal')[1];
    const onTable = { ...presser, instanceId: 'x', currentHp: presser.defense, move: String(presser.id) };
    const seated = (extra, energy = 10) => {
      const next = JSON.parse(JSON.stringify(state));
      next.seats.a.field = [{ ...onTable, ...extra }];
      next.seats.a.energy = energy;
      next.seats.a.health = 12;
      return next;
    };
    const press = (at) => applyIntent(at, { seat: 'a', intent: { type: 'move', instanceId: 'x' } });
    expect(legalIntents(seated({}), 'a').moves).toEqual(['x']);
    expect(legalIntents(seated({}), 'b').moves).toEqual([]);
    const done = press(seated({}));
    expect(done.ok).toBe(true);
    expect(done.state.seats.a.energy).toBe(10 - cost);
    expect(done.state.seats.a.health).toBe(12 + back);
    expect(done.state.seats.a.stats.healing).toBe(back);
    expect(done.state.seats.a.field[0].moveUsed).toBe(once ? 'fight' : 'turn');
    expect(press(done.state).error).toBe('spent');
    expect(press(seated({ summoningSick: true })).error).toBe('sick');
    expect(press(seated({}, 0)).error).toBe('no_energy');
    expect(press(seated({ move: undefined })).error).toBe('bad_card');
    expect(applyIntent(seated({}), { seat: 'b', intent: { type: 'move', instanceId: 'x' } }).error).toBe('out_of_turn');
  });

  it('can be given a better name, and every stored match still walks', () => {
    const tables = Array.from({ length: 12 }, (_, n) => playOut(deal(n + 1)));
    const told = tables.find(({ state }) => state.log.some((line) => line.includes(': ')));
    const reworded = { ...told.state, log: told.state.log.map((line) => `${line} (as they say now)`) };
    expect(stateHash(reworded)).toBe(stateHash(told.state));
    // A match from before there were moves was hashed with its log, and is still.
    const old = { ...told.state, rules: { ...told.state.rules, moves: undefined } };
    expect(stateHash({ ...old, log: reworded.log })).not.toBe(stateHash(old));
  });

  it('is stored whole, as the one field the press needs', () => {
    expect(intentForStore({ type: 'move', instanceId: 'a-3', extra: 'x' })).toEqual({ type: 'move', instanceId: 'a-3' });
  });
});

describe('a match from before moves', () => {
  it('has none, however its rules are written', () => {
    for (const rules of [undefined, null, pvpRules(null), { ...pvpRules(null), moves: 99 }]) {
      const state = createMatch({ ...deal(2), rules });
      expect('moves' in state.rules).toBe(false);
      expect(JSON.stringify(state)).not.toContain('"move"');
      expect(legalIntents({ ...state, phase: 'main', turn: 'a' }, 'a').moves).toEqual([]);
    }
  });

  it('refuses a move sent to it', () => {
    let state = createMatch({ seed: 5, deckA: starters, deckB: starters, nameA: 'Ann', nameB: 'Bob', rules: pvpRules(null), first: 'a' });
    for (const seat of ['a', 'b']) state = applyIntent(state, { seat, intent: { type: 'mulligan', toss: [] } }).state;
    const [card] = state.seats.a.hand.filter((c) => c.type === 'action');
    state.seats.a.field = [card];
    expect(applyIntent(state, { seat: 'a', intent: { type: 'move', instanceId: card.instanceId } }).ok).toBe(false);
  });

  it('does not walk a tape from a book it does not hold', () => {
    const { actions } = playOut(deal(4));
    const setup = deal(4);
    const log = packLog({ ...setup, names: ['Ann', 'Bob'], actions });
    expect(logProblem({ ...log, rules: { ...log.rules, moves: MOVE_BOOK + 1 } })).toBe('incompatible');
  });
});
