import { describe, it, expect } from 'vitest';
import {
  energyForTurn, cardWouldDoSomething, canRally, hasMoveLeft, openerFirst, openingBonus,
  playerEnergyForTurn, MAX_ENERGY, MAX_FIELD_SIZE, MOMENTUM_MAX,
} from './turn';

const creature = (over = {}) => ({ type: 'action', cost: 2, attack: 2, defense: 2, ability: 'none', ...over });
const special = (effect, over = {}) => ({ type: 'special', effect, cost: 1, amount: 2, ...over });

// A turn-start state with nothing in it; each test adds the one thing it is about.
const state = (over = {}) => ({
  hand: [], field: [], energy: 3, health: 30, maxHealth: 30, deckSize: 5, momentum: 0, ...over,
});

describe('energyForTurn', () => {
  it('starts at 3 and grows by one every second turn', () => {
    expect([1, 2, 3, 4, 5, 6].map(energyForTurn)).toEqual([3, 4, 4, 5, 5, 6]);
  });

  it('never goes past 10', () => {
    expect(energyForTurn(14)).toBe(10);
    expect(energyForTurn(40)).toBe(10);
  });
});

describe('openingBonus and playerEnergyForTurn', () => {
  const openBar = { extraEnergy: 1 };

  it('grants a modifier\'s extra energy on turn 1 and on no other turn', () => {
    expect(openingBonus(openBar, 1)).toBe(1);
    expect([2, 3, 6, 11].map((turn) => openingBonus(openBar, turn))).toEqual([0, 0, 0, 0]);
    expect(openingBonus({}, 1)).toBe(0);
    expect(openingBonus(undefined, 1)).toBe(0);
    expect(openingBonus(null, 1)).toBe(0);
  });

  // The rail prints this as the "/N" after the energy left. It read
  // energyForTurn alone, so an Open Bar night opened on "4/3".
  it('is the turn\'s whole grant: the curve, the night\'s bonus and the house rule', () => {
    expect(playerEnergyForTurn(1)).toBe(3);
    expect(playerEnergyForTurn(1, { modifier: openBar })).toBe(4);
    expect(playerEnergyForTurn(2, { modifier: openBar })).toBe(energyForTurn(2));
    expect(playerEnergyForTurn(1, { rule: { energy: 1 } })).toBe(4);
    expect(playerEnergyForTurn(1, { modifier: openBar, rule: { energy: 1 } })).toBe(5);
    expect(playerEnergyForTurn(3, { rule: { energy: -1 } })).toBe(energyForTurn(3) - 1);
  });

  it('never goes past 10, whatever the night and the house add', () => {
    expect(playerEnergyForTurn(40, { modifier: openBar, rule: { energy: 3 } })).toBe(MAX_ENERGY);
    expect(playerEnergyForTurn(1, { modifier: { extraEnergy: 20 } })).toBe(MAX_ENERGY);
  });

  it('agrees with energyForTurn when nothing is added', () => {
    for (const turn of [1, 2, 3, 4, 9, 14, 30]) {
      expect(playerEnergyForTurn(turn, { modifier: {}, rule: {} })).toBe(energyForTurn(turn));
    }
  });
});

describe('openerFirst', () => {
  const body = (id) => ({ id, type: 'action', attack: 1, defense: 2 });
  const trap = (id) => ({ id, type: 'trap', amount: 3 });
  const spell = (id, effect = 'heal') => ({ id, type: 'special', effect, amount: 5 });
  const ids = (cards) => cards.map((card) => card.id);

  it('leaves a deck whose first card is a creature exactly as it was', () => {
    const deck = [body('a'), spell('b'), body('c')];
    const { deck: out, opener } = openerFirst(deck);
    expect(opener).toBe(deck[0]);
    expect(out).toBe(deck);
  });

  it('opens on a trap, which sits face up and springs on the first swing at Chuck', () => {
    const deck = [trap('t'), body('a')];
    const { deck: out, opener } = openerFirst(deck);
    expect(opener).toBe(deck[0]);
    expect(ids(out)).toEqual(['t', 'a']);
  });

  it('moves the first card that belongs on a table in front of a special, and keeps the order of the rest', () => {
    const deck = [spell('h'), spell('d', 'draw'), body('a'), body('b'), trap('t')];
    const { deck: out, opener } = openerFirst(deck);
    expect(opener.id).toBe('a');
    expect(ids(out)).toEqual(['a', 'h', 'd', 'b', 't']);
    // The deck it was given is not reordered under the caller.
    expect(ids(deck)).toEqual(['h', 'd', 'a', 'b', 't']);
  });

  it('has no opener for a deck of nothing but specials, so the table opens empty', () => {
    const deck = [spell('h'), spell('d', 'draw')];
    const { deck: out, opener } = openerFirst(deck);
    expect(opener).toBeNull();
    expect(out).toBe(deck);
    expect(openerFirst([])).toEqual({ deck: [], opener: null });
  });

  it('never opens on a special, whatever the shuffle put first', () => {
    const cards = [body('a'), body('b'), trap('t'), spell('h'), spell('d', 'draw'), spell('p', 'buff')];
    for (let first = 0; first < cards.length; first += 1) {
      const deck = [cards[first], ...cards.filter((_, i) => i !== first)];
      const { deck: out, opener } = openerFirst(deck);
      expect(opener.type).not.toBe('special');
      expect(out[0]).toBe(opener);
      expect(ids(out).sort()).toEqual(ids(deck).sort());
    }
  });
});

describe('cardWouldDoSomething', () => {
  it('a heal does nothing at full health', () => {
    expect(cardWouldDoSomething(special('heal'), state())).toBe(false);
    expect(cardWouldDoSomething(special('heal'), state({ health: 29 }))).toBe(true);
  });

  it('a draw does nothing from an empty deck', () => {
    expect(cardWouldDoSomething(special('draw'), state({ deckSize: 0 }))).toBe(false);
    expect(cardWouldDoSomething(special('draw'), state({ deckSize: 1 }))).toBe(true);
  });

  it('a buff does nothing without a creature to pump (a trap does not count)', () => {
    expect(cardWouldDoSomething(special('buff'), state({ field: [{ type: 'trap' }] }))).toBe(false);
    expect(cardWouldDoSomething(special('buff'), state({ field: [creature()] }))).toBe(true);
  });

  it('a creature needs a free place on the table', () => {
    const full = Array.from({ length: MAX_FIELD_SIZE }, () => creature());
    expect(cardWouldDoSomething(creature(), state({ field: full }))).toBe(false);
    expect(cardWouldDoSomething(creature(), state({ field: full.slice(1) }))).toBe(true);
  });
});

describe('hasMoveLeft', () => {
  it('an empty turn has no move', () => {
    expect(hasMoveLeft(state())).toBe(false);
  });

  it('an affordable card is a move, an unaffordable one is not', () => {
    expect(hasMoveLeft(state({ hand: [creature({ cost: 3 })] }))).toBe(true);
    expect(hasMoveLeft(state({ hand: [creature({ cost: 4 })] }))).toBe(false);
  });

  it('prices swarm at its discount, as playCard does', () => {
    const swarm = creature({ ability: 'swarm', cost: 4 });
    expect(hasMoveLeft(state({ hand: [swarm], field: [creature({ hasAttacked: true })] }))).toBe(true);
    expect(hasMoveLeft(state({ hand: [swarm] }))).toBe(false);
  });

  it('a ready creature is a move; a warming-up or spent one, or a trap, is not', () => {
    expect(hasMoveLeft(state({ field: [creature()] }))).toBe(true);
    expect(hasMoveLeft(state({ field: [creature({ summoningSick: true })] }))).toBe(false);
    expect(hasMoveLeft(state({ field: [creature({ hasAttacked: true })] }))).toBe(false);
    expect(hasMoveLeft(state({ field: [{ type: 'trap' }] }))).toBe(false);
  });

  it('a legal play that would do nothing is not a move', () => {
    expect(hasMoveLeft(state({ hand: [special('heal')] }))).toBe(false);
  });

  it('a full gauge is a move only with a creature to rally', () => {
    const spent = creature({ hasAttacked: true });
    expect(hasMoveLeft(state({ momentum: MOMENTUM_MAX, field: [spent] }))).toBe(true);
    expect(hasMoveLeft(state({ momentum: MOMENTUM_MAX }))).toBe(false);
    expect(hasMoveLeft(state({ momentum: MOMENTUM_MAX - 1, field: [spent] }))).toBe(false);
  });
});

describe('canRally', () => {
  // The board shows Rally on exactly this. It used to show it on a full gauge
  // alone, so with the table cleared a brass Rally that pumped nobody sat
  // beside the brass End Turn that "no moves left" lights.
  it('needs a full gauge and a creature on the table', () => {
    const spent = creature({ hasAttacked: true });
    expect(canRally(state({ momentum: MOMENTUM_MAX, field: [spent] }))).toBe(true);
    expect(canRally(state({ momentum: MOMENTUM_MAX - 1, field: [spent] }))).toBe(false);
    expect(canRally(state({ momentum: MOMENTUM_MAX }))).toBe(false);
    // A trap is not rallied (rallyField leaves traps alone), so it does not count.
    expect(canRally(state({ momentum: MOMENTUM_MAX, field: [{ type: 'trap' }] }))).toBe(false);
  });

  it('is never offered while End Turn is lit for having no move left', () => {
    // Every combination of gauge and table: a rally-able board is a move.
    for (const momentum of [0, MOMENTUM_MAX - 1, MOMENTUM_MAX]) {
      for (const field of [[], [{ type: 'trap' }], [creature({ hasAttacked: true })], [creature({ summoningSick: true })]]) {
        const s = state({ momentum, field });
        expect(canRally(s) && !hasMoveLeft(s)).toBe(false);
      }
    }
  });
});
