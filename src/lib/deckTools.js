// The Deck Builder's hands: "Deal me a deck", "Fill the gaps", the shape of a
// deck, its plain warnings, and the orders its card list can be sorted in.
// Pure. No store, no React and no clock or dice: the same cards in the same
// season always deal the same ten, so a tile can show the deck it will deal.

import { energyForTurn } from '../components/GameBoard/turn.js';
import { RARITY_ORDER } from './rarity.js';

export const DECK_SIZE = 10;
export const MAX_COPIES = 2;

// ---------------------------------------------------------------------------
// The three styles
// ---------------------------------------------------------------------------

// What each style is after. `types` is how many of each kind the ten should
// hold; `curve` is how many cards it wants at each cost (the last column is
// "that much or more"); `attack` and `health` are what a point of either is
// worth to it, and `ability` and `effect` what a keyword or a special adds.
// The words a player reads about them are in src/components/deck/deckCopy.js,
// and deckTools.test.js holds those words to the decks these numbers deal.
export const DECK_STYLES = [
  {
    id: 'fast',
    types: { action: 8, trap: 1, special: 1 },
    curve: [2, 4, 1, 1, 0, 0],
    attack: 1.35,
    health: 0.6,
    ability: {
      fury: 1.2, piercing: 0.8, stealth: 0.9, rush: 0.9, smitten: 0.9, strip: 0.8, swarm: 0.8, royal: 1, orders: 0.5,
      shield: 0.6, taunt: 0.4, protect: 0.2, cutoff: 0.6, tab: 0.2, eggnog: 0.8, naughty: 1, sack: 0.8, regift: 0.2,
      mistletoe: 0, blackout: -0.6, hungover: -1.4, pour: 0,
    },
    effect: { buff: 3, damage: 2.4, heal: 0.6, draw: 0.8, topUp: 1, lastOrders: 1, cutOff: 1.2, onTab: 1 },
  },
  {
    id: 'steady',
    types: { action: 8, trap: 1, special: 1 },
    curve: [2, 3, 2, 1, 0, 0],
    attack: 1,
    health: 1,
    ability: {
      fury: 1, piercing: 0.7, stealth: 0.7, rush: 0.5, smitten: 0.8, strip: 0.7, swarm: 0.6, royal: 1, orders: 0.4,
      shield: 1.2, taunt: 0.8, protect: 0.8, cutoff: 0.7, tab: 0.6, eggnog: 0.8, naughty: 0.8, sack: 0.8, regift: 0.4,
      mistletoe: 0.2, blackout: -0.5, hungover: -1.2, pour: 0.3,
    },
    effect: { buff: 2, damage: 2.4, heal: 2.2, draw: 1, topUp: 2, lastOrders: 2, cutOff: 1.4, onTab: 1 },
  },
  {
    id: 'stubborn',
    types: { action: 8, trap: 1, special: 1 },
    curve: [2, 2, 2, 1, 1, 0],
    attack: 0.9,
    health: 1.2,
    ability: {
      fury: 0.8, piercing: 0.3, stealth: 0.4, rush: 0.2, smitten: 0.4, strip: 0.4, swarm: 0.4, royal: 0.6, orders: 0.4,
      shield: 2, taunt: 2, protect: 1.4, cutoff: 1, tab: 1, eggnog: 0.6, naughty: 0.4, sack: 0.8, regift: 0.5,
      mistletoe: 0.4, blackout: -0.5, hungover: -1.2, pour: 0.8,
    },
    effect: { buff: 1, damage: 2.4, heal: 3, draw: 0.8, topUp: 2.4, lastOrders: 2.6, cutOff: 1.6, onTab: 0.4 },
  },
];

export const styleById = (id) => DECK_STYLES.find((style) => style.id === id) || DECK_STYLES[1];

const column = (cost) => Math.min(Math.max(Math.trunc(Number(cost) || 0), 1), DECK_STYLES[0].curve.length) - 1;

// A bear that hits for one clears nothing: against Chuck's crew the decks that
// lean on them lose to the clock.
const FEEBLE = 1.5;

/** What one card is worth to a style on its own, before the curve has a say. */
export const cardWorth = (card, style) => {
  if (card.type === 'action') {
    return (card.attack || 0) * style.attack + (card.defense || 0) * style.health
      + (style.ability[card.ability] ?? 0) - (card.cost || 0) * 1.5
      - ((card.attack || 0) < 2 ? FEEBLE : 0);
  }
  const amount = Number(card.amount) || 0;
  return (style.effect[card.effect] ?? 0) + amount * 0.5 - (card.cost || 0);
};

// ---------------------------------------------------------------------------
// Dealing
// ---------------------------------------------------------------------------

// What a place on the curve is worth beside the card's own worth: a card that
// fills a column the style still wants, against one that piles onto a column
// already full. And the small price of a second copy, so a wide collection is
// dealt as ten different cards wherever the next best is nearly as good.
const CURVE_FILL = 1.2;
const CURVE_PILE = 1.4;
const SECOND_COPY = 0.9;

const countTypes = (cards) => {
  const count = { action: 0, trap: 0, special: 0 };
  for (const card of cards) count[card.type] += 1;
  return count;
};

const curveWorth = (plan, curve, card) => {
  const over = curve[column(card.cost)] - plan.curve[column(card.cost)];
  return over < 0 ? CURVE_FILL : -CURVE_PILE * (over + 1);
};

/**
 * Deals a deck from the cards a player owns.
 *
 * `pool` is the cards that may be dealt, in catalogue order: owned, and in
 * season (the caller asks isCardAvailable; what is in season is the server's
 * answer and not this file's business). `keep` is a part-built deck to fill
 * rather than replace: every one of its cards stays, in its place, whatever it
 * is. Returns the deck's card objects, `keep` first and the dealt cards after
 * it cheapest first, and never more than `size`. Shorter than `size` only when
 * the pool runs out of legal copies.
 */
export const dealDeck = ({ pool, style = 'steady', keep = [], size = DECK_SIZE, maxCopies = MAX_COPIES }) => {
  const plan = styleById(style);
  const kept = keep.slice(0, size);
  const deck = [...kept];
  const copies = new Map();
  for (const card of deck) copies.set(card.id, (copies.get(card.id) || 0) + 1);
  const types = countTypes(deck);
  const curve = plan.curve.map(() => 0);
  for (const card of deck) if (card.type === 'action') curve[column(card.cost)] += 1;

  while (deck.length < size) {
    let best = null;
    let bestScore = -Infinity;
    // A kind the plan has enough of waits until nothing else is left to deal.
    for (const strict of [true, false]) {
      for (const card of pool) {
        const held = copies.get(card.id) || 0;
        if (held >= maxCopies) continue;
        if (strict && types[card.type] >= plan.types[card.type]) continue;
        const score = cardWorth(card, plan) + (card.type === 'action' ? curveWorth(plan, curve, card) : 0)
          - held * SECOND_COPY;
        if (score > bestScore) { best = card; bestScore = score; }
      }
      if (best) break;
    }
    if (!best) break;
    deck.push(best);
    copies.set(best.id, (copies.get(best.id) || 0) + 1);
    types[best.type] += 1;
    if (best.type === 'action') curve[column(best.cost)] += 1;
  }
  const dealt = deck.slice(kept.length)
    .map((card, i) => ({ card, i }))
    .sort((a, b) => a.card.cost - b.card.cost || a.i - b.i)
    .map((row) => row.card);
  return [...kept, ...dealt];
};

/** The cards the dealer may use: owned ones, in season, in catalogue order. */
export const dealablePool = (catalog, ownedIds, available = () => true) => {
  const owned = new Set(ownedIds);
  return catalog.filter((card) => owned.has(card.id) && available(card.id));
};

// ---------------------------------------------------------------------------
// The shape of a deck
// ---------------------------------------------------------------------------

export const CARD_TYPES = ['action', 'trap', 'special'];
export const CURVE_LABELS = ['1', '2', '3', '4', '5', '6+'];

const sum = (cards, key) => cards.reduce((total, card) => total + (Number(card[key]) || 0), 0);

/**
 * What a list of cards adds up to: how many cost what (and of which kind), how
 * many of each kind and tier, the average cost, and the attack and health its
 * bears bring between them.
 */
export const deckShape = (cards) => {
  const curve = CURVE_LABELS.map((label) => ({ label, total: 0, action: 0, trap: 0, special: 0 }));
  const rarity = Object.fromEntries(RARITY_ORDER.map((tier) => [tier, 0]));
  for (const card of cards) {
    const col = curve[column(card.cost)];
    col[card.type] += 1;
    col.total += 1;
    if (card.rarity in rarity) rarity[card.rarity] += 1;
  }
  const bears = cards.filter((card) => card.type === 'action');
  return {
    total: cards.length,
    types: countTypes(cards),
    curve,
    rarity,
    average: cards.length ? sum(cards, 'cost') / cards.length : 0,
    attack: sum(bears, 'attack'),
    health: sum(bears, 'defense'),
  };
};

// The first turn a cost can be paid on, on an ordinary night: no house rule and
// no nightly twist adding or taking a point.
const LAST_TURN = 20;
export const firstTurnFor = (cost) => {
  for (let turn = 1; turn <= LAST_TURN; turn += 1) if (energyForTurn(turn) >= cost) return turn;
  return LAST_TURN;
};

// A deck is only judged once there is half of one: told "no bears" on the first
// card in, a player is being nagged, not warned.
export const WARN_FROM = Math.ceil(DECK_SIZE / 2);
const FEW_BEARS = 3;
const FEW_OPENERS = 2;

/**
 * What is wrong with a deck, worst first, and only what is true of the cards in
 * it now. Each row is an id and its figures; the words are deckCopy's.
 *
 * `outOfSeason` is the deck's cards that are not in season, and the caller
 * passes it only when the server has said what is.
 */
export const deckWarnings = (cards, { outOfSeason = [] } = {}) => {
  const rows = [];
  if (cards.length >= WARN_FROM) {
    const bears = cards.filter((card) => card.type === 'action').length;
    const full = cards.length >= DECK_SIZE;
    if (bears === 0) rows.push({ id: 'noBears' });
    else if (full && bears <= FEW_BEARS) rows.push({ id: 'fewBears', count: bears });
    const first = Math.min(...cards.map((card) => firstTurnFor(card.cost)));
    const openers = cards.filter((card) => firstTurnFor(card.cost) === 1).length;
    if (first > 1) rows.push({ id: 'slowStart', turn: first });
    else if (full && openers <= FEW_OPENERS) rows.push({ id: 'fewOpeners', count: openers });
  }
  if (outOfSeason.length > 0) {
    rows.push({ id: 'outOfSeason', names: [...new Set(outOfSeason.map((card) => card.name))] });
  }
  return rows;
};

// ---------------------------------------------------------------------------
// The order the card list is in
// ---------------------------------------------------------------------------

export const SORT_ORDERS = ['house', 'cost', 'attack', 'health', 'rarity', 'name', 'newest'];

const tier = (card) => RARITY_ORDER.indexOf(card.rarity);
// Traps and specials have no attack or health of their own; they go last.
const stat = (card, key) => (card.type === 'action' ? card[key] || 0 : -1);

/**
 * `cards` in an order, as a new array; ties keep the order they came in (the
 * catalogue's). `ownedIds` is the save's list, which grows at the end, so the
 * newest card is the last of it.
 */
export const sortCards = (cards, order, ownedIds = []) => {
  const arrived = order === 'newest' ? new Map(ownedIds.map((id, i) => [id, i])) : null;
  const compare = {
    cost: (a, b) => a.cost - b.cost,
    attack: (a, b) => stat(b, 'attack') - stat(a, 'attack'),
    health: (a, b) => stat(b, 'defense') - stat(a, 'defense'),
    rarity: (a, b) => tier(b) - tier(a),
    name: (a, b) => a.name.localeCompare(b.name, 'en'),
    newest: (a, b) => (arrived.get(b.id) ?? -1) - (arrived.get(a.id) ?? -1),
  }[order];
  return compare ? [...cards].sort(compare) : [...cards];
};
