import { describe, it, expect } from 'vitest';
import { ALL_CARDS, FRESH_START } from '@/stores/gameStore';
import { energyForTurn } from '@/components/GameBoard/turn';
import { mulberry32, simulateGame } from '@/utils/battleSim';
import { BUNDLED_SEASON_IDS } from '@/data/seasonsCatalog';
import { playHouseFight, STARTER_DECK_IDS } from './houseSim';
import { isCardAvailable } from './seasons';
import {
  CARD_TYPES, CURVE_LABELS, DECK_SIZE, DECK_STYLES, MAX_COPIES, SORT_ORDERS, WARN_FROM,
  dealDeck, dealablePool, deckShape, deckWarnings, firstTurnFor, sortCards, styleById,
} from './deckTools';

const byId = new Map(ALL_CARDS.map((card) => [card.id, card]));
const cardsOf = (ids) => ids.map((id) => byId.get(id));
const ids = (cards) => cards.map((card) => card.id);
const STARTERS = FRESH_START.cardIds;

// A collection a player might have: the starters and `extra` more, picked by a
// fixed seed so every run plays the same cards.
const collection = (seed, extra) => {
  const random = mulberry32(seed);
  const rest = ALL_CARDS.map((card) => card.id).filter((id) => !STARTERS.includes(id));
  for (let i = rest.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return dealablePool(ALL_CARDS, [...STARTERS, ...rest.slice(0, extra)]);
};
const COLLECTIONS = [
  ['the starters alone', collection(1, 0)],
  ['five more', collection(2, 5)],
  ['twelve more', collection(3, 12)],
  ['thirty more', collection(4, 30)],
  ['seventy more', collection(5, 70)],
  ['every card', dealablePool(ALL_CARDS, ALL_CARDS.map((card) => card.id))],
];
const STYLES = DECK_STYLES.map((style) => style.id);

const copiesOk = (deck) => {
  const count = new Map();
  for (const card of deck) count.set(card.id, (count.get(card.id) || 0) + 1);
  return [...count.values()].every((n) => n <= MAX_COPIES);
};

describe('dealDeck', () => {
  it('deals the same ten for the same cards, however the save lists them', () => {
    for (const [, pool] of COLLECTIONS) {
      const shuffled = dealablePool(ALL_CARDS, ids(pool).reverse());
      for (const style of STYLES) {
        expect(ids(dealDeck({ pool: shuffled, style }))).toEqual(ids(dealDeck({ pool, style })));
      }
    }
  });

  it.each(COLLECTIONS)('is legal and playable from %s', (_, pool) => {
    for (const style of STYLES) {
      const deck = dealDeck({ pool, style });
      expect(deck).toHaveLength(DECK_SIZE);
      expect(copiesOk(deck)).toBe(true);
      expect(deck.every((card) => pool.includes(card))).toBe(true);
      const shape = deckShape(deck);
      // Enough bodies, an answer or two, and something to do on turn one: with
      // five openers in the ten, one opening hand in 252 has none of them.
      expect(shape.types.action).toBeGreaterThanOrEqual(7);
      expect(shape.types.trap + shape.types.special).toBeGreaterThanOrEqual(1);
      expect(deck.filter((card) => card.type === 'action' && card.cost <= energyForTurn(1)).length)
        .toBeGreaterThanOrEqual(5);
      expect(deckWarnings(deck)).toEqual([]);
    }
  });

  it('keeps every card already picked, in its place, and fills the rest', () => {
    const pool = COLLECTIONS[3][1];
    for (const style of STYLES) {
      for (const keep of [cardsOf([30, 30, 42]), cardsOf([6]), cardsOf([1, 2, 3, 4, 5, 6, 40, 41, 42])]) {
        const deck = dealDeck({ pool, style, keep });
        expect(deck).toHaveLength(DECK_SIZE);
        expect(deck.slice(0, keep.length)).toEqual(keep);
        expect(copiesOk(deck)).toBe(true);
      }
    }
  });

  it('counts the kept cards: a deck of traps is filled with bears, not more traps', () => {
    const keep = cardsOf([30, 30, 31, 31]);
    const deck = dealDeck({ pool: COLLECTIONS[0][1], keep });
    expect(deckShape(deck).types).toEqual({ action: 5, trap: 4, special: 1 });
  });

  it('leaves a full deck alone', () => {
    const keep = cardsOf(STARTER_DECK_IDS);
    expect(dealDeck({ pool: COLLECTIONS[5][1], keep })).toEqual(keep);
  });

  it('deals what there is when the cards run out, and never a third copy', () => {
    const deck = dealDeck({ pool: cardsOf([1, 2, 30]) });
    expect(deck).toHaveLength(6);
    expect(copiesOk(deck)).toBe(true);
    expect(dealDeck({ pool: [] })).toEqual([]);
  });

  it('never deals a card the season keeps out', () => {
    // Before the server has said what is on, nothing seasonal is.
    const all = ALL_CARDS.map((card) => card.id);
    const pool = dealablePool(ALL_CARDS, all, (id) => isCardAvailable(id, { loaded: false, seasons: [] }));
    expect(pool).toHaveLength(ALL_CARDS.length - BUNDLED_SEASON_IDS.size);
    for (const style of STYLES) {
      expect(dealDeck({ pool, style }).some((card) => BUNDLED_SEASON_IDS.has(card.id))).toBe(false);
    }
  });

  it('an unknown style is the steady one', () => {
    expect(styleById('drunk').id).toBe('steady');
  });

  // deckCopy says the first puts attack before health, the last health before
  // attack and the middle one weighs them alike: how they choose, not a promise
  // about any one collection, where the best hitter may also be the toughest.
  it('deals three different tempers', () => {
    expect(DECK_STYLES.map((style) => Math.sign(style.attack - style.health))).toEqual([1, 0, -1]);
    const lean = STYLES.map((style) => COLLECTIONS.map(([, pool]) => {
      const shape = deckShape(dealDeck({ pool, style }));
      return shape.attack / shape.health;
    }));
    const average = (list) => list.reduce((a, b) => a + b, 0) / list.length;
    expect(average(lean[0])).toBeGreaterThan(average(lean[1]));
    expect(average(lean[1])).toBeGreaterThan(average(lean[2]));
    lean[0].forEach((fast, i) => expect(fast).toBeGreaterThanOrEqual(lean[2][i]));
  });
});

// The dealer promises a deck, not a win, and no line in the game says its decks
// are strong. What is held here is the floor: handing yourself over to it is
// not worse than keeping the ten the game starts you with.
describe('a dealt deck is no worse than the starter deck', () => {
  const starter = cardsOf(STARTER_DECK_IDS);
  // Each deck opens half of the games.
  const headToHead = (deck, games, seed) => {
    const random = mulberry32(seed);
    let score = 0;
    for (let i = 0; i < games; i += 1) {
      const first = i % 2 === 0;
      const result = first ? simulateGame(deck, starter, random) : simulateGame(starter, deck, random);
      if (result === 'draw') score += 0.5;
      else if ((result === 'a') === first) score += 1;
    }
    return score / games;
  };

  it('is a fair ruler: the starter deck against itself is a coin toss', () => {
    expect(Math.abs(headToHead(starter, 600, 11) - 0.5)).toBeLessThan(0.06);
  });

  it.each(COLLECTIONS)('head to head, from %s', (_, pool) => {
    for (const style of STYLES) {
      expect(headToHead(dealDeck({ pool, style }), 300, 7), style).toBeGreaterThanOrEqual(0.5);
    }
  });

  it('a starter deck with four cards pulled is no worse for being filled', () => {
    const keep = starter.slice(0, 6);
    for (const [, pool] of COLLECTIONS) {
      expect(headToHead(dealDeck({ pool, keep }), 300, 7)).toBeGreaterThanOrEqual(0.5);
    }
  });

  it('and against Chuck, on the house engine', () => {
    const rate = (playerIds) => {
      let won = 0;
      for (let seed = 1; seed <= 40; seed += 1) {
        if (playHouseFight({ seed: seed * 7919, difficulty: 'normal', policy: 'competent', playerIds }).won) won += 1;
      }
      return won / 40;
    };
    const own = rate([...STARTER_DECK_IDS]);
    for (const style of STYLES) {
      const rates = COLLECTIONS.map(([, pool]) => rate(ids(dealDeck({ pool, style }))));
      const average = rates.reduce((a, b) => a + b, 0) / rates.length;
      expect(average, `${style} ${rates.join(' ')} against ${own}`).toBeGreaterThanOrEqual(own);
    }
  }, 60000);
});

describe('deckShape', () => {
  it('counts the starter deck', () => {
    const deck = cardsOf(STARTER_DECK_IDS);
    const shape = deckShape(deck);
    expect(shape.total).toBe(10);
    expect(shape.curve.map((col) => col.label)).toEqual(CURVE_LABELS);
    expect(shape.curve.reduce((n, col) => n + col.total, 0)).toBe(10);
    for (const type of CARD_TYPES) {
      const count = deck.filter((card) => card.type === type).length;
      expect(shape.types[type]).toBe(count);
      expect(shape.curve.reduce((n, col) => n + col[type], 0)).toBe(count);
    }
    expect(Object.values(shape.rarity).reduce((a, b) => a + b, 0)).toBe(10);
    expect(shape.average).toBeCloseTo(deck.reduce((n, card) => n + card.cost, 0) / 10);
  });

  it('puts everything from six up in the last column', () => {
    const dear = ALL_CARDS.filter((card) => card.cost >= 6);
    expect(dear.length).toBeGreaterThan(0);
    expect(deckShape(dear).curve.at(-1).total).toBe(dear.length);
  });

  it('is all noughts for an empty deck', () => {
    const shape = deckShape([]);
    expect(shape.average).toBe(0);
    expect(shape.curve.every((col) => col.total === 0)).toBe(true);
  });
});

describe('deckWarnings', () => {
  const at = (cost, type = 'action') => ({ id: `${type}${cost}`, name: `${type} ${cost}`, type, cost });
  const times = (n, card) => Array.from({ length: n }, () => card);
  const found = (cards, options) => deckWarnings(cards, options).map((row) => row.id);

  it('says nothing about the starter deck, an empty one or the first few cards', () => {
    expect(deckWarnings(cardsOf(STARTER_DECK_IDS))).toEqual([]);
    expect(deckWarnings([])).toEqual([]);
    expect(deckWarnings(times(WARN_FROM - 1, at(6, 'trap')))).toEqual([]);
  });

  it('no bears, from half a deck; few bears, only once it is full', () => {
    expect(found(times(5, at(1, 'trap')))).toEqual(['noBears']);
    const few = [...times(3, at(1)), ...times(6, at(1, 'trap'))];
    expect(found(few)).toEqual([]);
    expect(deckWarnings([...few, at(1, 'trap')])).toEqual([{ id: 'fewBears', count: 3 }]);
    expect(found([...times(4, at(1)), ...times(6, at(1, 'trap'))])).toEqual([]);
  });

  it('names the first turn anything can be paid for, from the real energy curve', () => {
    for (const cost of [4, 5, 6, 7]) {
      const [row] = deckWarnings(times(10, at(cost)));
      expect(row.id).toBe('slowStart');
      expect(energyForTurn(row.turn)).toBeGreaterThanOrEqual(cost);
      expect(energyForTurn(row.turn - 1)).toBeLessThan(cost);
      expect(firstTurnFor(cost)).toBe(row.turn);
    }
    expect(found([...times(9, at(5)), at(3)])).toEqual(['fewOpeners']);
    expect(found([...times(7, at(5)), ...times(3, at(3))])).toEqual([]);
  });

  it('names the cards out of season, once each, and only when told', () => {
    const late = { ...at(1), name: 'Late' };
    expect(deckWarnings([late], { outOfSeason: [late, late] })).toEqual([{ id: 'outOfSeason', names: ['Late'] }]);
  });
});

describe('sortCards', () => {
  const pool = ALL_CARDS.slice(0, 60);

  it('every order holds the same cards and leaves the list it was given alone', () => {
    const before = ids(pool);
    for (const order of SORT_ORDERS) {
      expect([...ids(sortCards(pool, order, before))].sort()).toEqual([...before].sort());
    }
    expect(ids(pool)).toEqual(before);
    expect(ids(sortCards(pool, 'house'))).toEqual(before);
    expect(ids(sortCards(pool, 'nonsense'))).toEqual(before);
  });

  it('runs each order the way its name says', () => {
    const falling = (list) => list.every((n, i) => i === 0 || list[i - 1] >= n);
    expect(falling(sortCards(pool, 'cost').map((card) => -card.cost))).toBe(true);
    const bears = (order) => sortCards(pool, order).filter((card) => card.type === 'action');
    expect(falling(bears('attack').map((card) => card.attack))).toBe(true);
    expect(falling(bears('health').map((card) => card.defense))).toBe(true);
    expect(sortCards(pool, 'attack').slice(bears('attack').length).every((card) => card.type !== 'action')).toBe(true);
    expect(sortCards(ALL_CARDS, 'rarity')[0].rarity).toBe('legendary');
    expect(sortCards(ALL_CARDS, 'rarity').at(-1).rarity).toBe('common');
    const names = sortCards(ALL_CARDS, 'name').map((card) => card.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en')));
  });

  it('newest is the last card the save took in', () => {
    const owned = [3, 1, 2];
    expect(ids(sortCards(cardsOf([1, 2, 3]), 'newest', owned))).toEqual([2, 1, 3]);
  });
});
