// The half of a bear's move that is a number rather than an event: attack it
// has while something is true, damage it does not take, damage it adds. The hit
// maths (battleUtils.js) reads these three, so the badge on the card, the figure
// printed on a target, Chuck's aim and the hit itself cannot disagree.
//
// A card does its move only where the fight stamped `move` on it (stampMove in
// moves.js). A card with no stamp is a card of the old rules, which every
// stored fight and every open ticket was played on.
import { BEAR_MOVES } from '../data/bearMoves.js';

const own = (key) => Object.prototype.hasOwnProperty.call(BEAR_MOVES, key);

/** The move this card is playing with, or null: no stamp, no move. */
export const moveOn = (card) => (card?.move != null && own(card.move) ? BEAR_MOVES[card.move] : null);

/** "At 10 HP or less": the owner's health a move can ask about. */
export const LOW_HP = 10;

const hpOf = (card) => card.currentHp ?? card.defense ?? 0;
const sameCard = (a, b) => (
  a.instanceId !== undefined && b.instanceId !== undefined ? a.instanceId === b.instanceId : a === b
);
const others = (card, field) => (field || []).filter((c) => c.type === 'action' && !sameCard(c, card));

/**
 * What a move can ask about its own side. The hit maths knows the card, its own
 * field and its owner's health and nothing of the other side, so only these can
 * stand on a number (`might`, `tough`).
 */
export const OWN_CONDITIONS = {
  hurt: (card) => hpOf(card) < (card.defense ?? 0),
  whole: (card) => hpOf(card) >= (card.defense ?? 0),
  alone: (card, field) => others(card, field).length === 0,
  company: (card, field) => others(card, field).length > 0,
  crowd: (card, field) => others(card, field).length >= 2,
  low: (_card, _field, health) => Number.isFinite(health) && health > 0 && health <= LOW_HP,
};

const holds = (move, card, field, health) => !move.if || !!OWN_CONDITIONS[move.if]?.(card, field, health);

/** Attack the card swings with on top of its own: a move that is on, and a surge that lasts the turn. */
export const moveMight = (card, field = [], health) => {
  const move = moveOn(card);
  if (!move) return card?.surge || 0;
  let extra = card.surge || 0;
  if (move.might && holds(move, card, field, health)) extra += move.might;
  if (move.pack) extra += move.pack * others(card, field).length;
  return extra;
};

/** Taken off a swing at this bear. The card alone: a hit does not know whose table it lands on. */
export const moveTough = (target) => {
  const move = moveOn(target);
  return move?.tough && holds(move, target) ? move.tough : 0;
};

const AGAINST = {
  hurt: (attacker, target) => hpOf(target) < (target.defense ?? 0),
  bigger: (attacker, target) => (target.attack || 0) > (attacker.attack || 0),
};

/** Added to a swing at this particular bear. */
export const moveVersus = (attacker, target) => {
  const move = moveOn(attacker);
  return move?.versus && AGAINST[move.vs]?.(attacker, target) ? move.versus : 0;
};

/**
 * A new turn for its controller: what a move left on the card for one turn comes
 * off. A move that goes once a fight stays spent. Cards of the old rules come
 * back as they are, fields and all, because a stored fight is told by its hash.
 */
export const freshMarks = (card) => {
  if (card.move == null && card.surge === undefined) return card;
  const { surge: _surge, movedAgain: _again, moveUsed, ...rest } = card;
  return moveUsed === 'fight' ? { ...rest, moveUsed } : rest;
};
