// Test only. Seeded house fights played by a player who takes any legal move,
// for the tests that ask something of every fight rather than of one: that the
// engine still answers as it did (houseBattle.events.test.js), and that what
// it says happened is what the board shows (GameBoard/fightStory.test.js).
//
// The cards are this file's own, one per ability, effect and trap, so retuning
// a real card moves nothing here. What a new card does is the engine's
// business; what it costs is not.

import { nextRandom } from './combat/rng.js';
import { canAttack, canSwingFace, effectiveCost, getValidTargets } from '../utils/battleUtils.js';
import { BEAR_MOVES } from '../data/bearMoves.js';
import { applyHouseIntent, createHouseFight, houseHash } from './houseBattle.js';
import { hasMoves } from './houseEngine.js';
import { readyMoves } from './moves.js';

const ABILITIES = [
  'none', 'taunt', 'piercing', 'shield', 'stealth', 'protect', 'fury', 'swarm', 'royal', 'rush', 'hungover',
  'smitten', 'blackout', 'pour', 'orders', 'cutoff', 'tab', 'eggnog', 'strip', 'regift', 'mistletoe', 'naughty', 'sack',
];

const bear = (ability, index) => ({
  id: 9000 + index,
  name: `Fuzz ${ability}`,
  type: 'action',
  ability,
  cost: 1 + (index % 3),
  attack: 1 + (index % 5),
  defense: 2 + ((index * 3) % 5),
  rarity: 'common',
});

export const FUZZ_CARDS = Object.freeze([
  ...ABILITIES.map(bear),
  ...['heal', 'draw', 'buff', 'topUp', 'lastOrders', 'cutOff', 'onTab', 'nothingKnown'].map((effect, index) => ({
    id: 9100 + index, name: `Fuzz ${effect}`, type: 'special', effect, amount: 1 + (index % 3), cost: 1, rarity: 'common',
  })),
  { id: 9200, name: 'Fuzz trap', type: 'trap', amount: 4, cost: 1, rarity: 'common' },
  { id: 9201, name: 'Fuzz interest', type: 'trap', amount: 3, interest: 2, cost: 1, rarity: 'common' },
]);

/**
 * The same again with a move on every bear: one bear for each row of the book,
 * under the row's own id, with this file's figures and abilities. A move that
 * has been in a real fight is not edited (moveBook.test.js), so these hold too.
 */
export const FUZZ_BOOK = Object.freeze([
  ...Object.keys(BEAR_MOVES).map((id, index) => ({ ...bear(ABILITIES[index % ABILITIES.length], index), id })),
  ...Array(3).fill(FUZZ_CARDS.filter((card) => card.type !== 'action')).flat(),
]);

const NIGHTS = [
  null, null, null,
  { id: 'extra', extraEnergy: 1 },
  { id: 'clock', fatigueFromTurn: 4 },
  { id: 'short', startingHealth: 25 },
  { id: 'dice', opponentAttack: 1 },
];
const RULES = ['standard', 'standard', 'openBar', 'rough', 'twoDrink', 'boss'];

/** A stream of dice of its own, so the player's choices never touch the fight's. */
export function dice(seed) {
  let state = seed >>> 0;
  const roll = () => {
    const next = nextRandom(state);
    state = next.state;
    return next.value;
  };
  return { roll, pick: (rows) => rows[Math.floor(roll() * rows.length)] };
}

/** The deal of fight `seed`: decks, night, rule and difficulty all follow from it. */
export function fuzzSetup(seed, engine, cards = hasMoves(engine) ? FUZZ_BOOK : FUZZ_CARDS) {
  const { pick } = dice(seed * 7919 + 1);
  const deck = (size) => Array.from({ length: size }, () => pick(cards));
  return {
    seed,
    engine,
    playerCards: deck(6 + (seed % 7)),
    opponentCards: deck(5 + (seed % 6)),
    difficulty: pick(['easy', 'normal', 'hard']),
    ruleId: pick(RULES),
    nightly: pick(NIGHTS),
  };
}

const someMove = (state, { roll, pick }) => {
  const { field, hand, energy, momentum } = state.player;
  const moves = [];
  for (const card of hand) if (effectiveCost(card, field) <= energy) moves.push({ t: 'play', i: card.instanceId });
  const targets = getValidTargets(field, state.opponent.field);
  for (const card of field.filter(canAttack)) {
    if (targets.length > 0) {
      moves.push({ t: 'attack', a: card.instanceId, g: card.ability === 'blackout' ? undefined : pick(targets).instanceId });
    } else if (canSwingFace(card)) moves.push({ t: 'attack', a: card.instanceId, g: 'face' });
  }
  for (const card of readyMoves({ me: state.player, foe: state.opponent })) moves.push({ t: 'move', i: card.instanceId });
  if (momentum >= 10) moves.push({ t: 'rally' });
  // Ends the turn now and then with moves left, so attacks and cards pile up.
  return moves.length === 0 || roll() < 0.18 ? { t: 'end' } : pick(moves);
};

/**
 * Play fight `seed` out. `engine` is the table's version; `play` and `deal`
 * take the engine's two functions, so another copy of it can be asked the same
 * thing. `onStep({ before, intent, step, events })` sees every move that was
 * taken. Answers the hashes, one per state, and the last state.
 */
export function fuzzFight(seed, {
  engine, cards, record = false, onDeal, onStep, play = applyHouseIntent, deal = createHouseFight, hash = houseHash,
} = {}) {
  const chance = dice(seed + 1);
  const dealt = record ? [] : null;
  let state = deal({ ...fuzzSetup(seed, engine, cards), ...(record ? { events: dealt } : {}) });
  onDeal?.({ state, events: dealt });
  const hashes = [hash(state)];
  for (let moves = 0; state.phase !== 'over' && moves < 390; moves += 1) {
    const intent = state.phase === 'mulligan'
      ? { t: 'mulligan', toss: state.player.hand.filter(() => chance.roll() < 0.3).map((card) => card.instanceId) }
      : someMove(state, chance);
    const events = record ? [] : null;
    const step = record ? play(state, intent, events) : play(state, intent);
    // A full table refuses a bear. The turn is ended instead.
    if (!step.ok) {
      hashes.push(step.reason);
      const end = record ? [] : null;
      const passed = record ? play(state, { t: 'end' }, end) : play(state, { t: 'end' });
      onStep?.({ before: state, intent: { t: 'end' }, step: passed, events: end });
      state = passed.state;
    } else {
      onStep?.({ before: state, intent, step, events });
      state = step.state;
    }
    hashes.push(hash(state));
  }
  return { hashes, state };
}
