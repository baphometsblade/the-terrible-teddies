// The turn's rules that more than one part of the board needs: how much
// energy a turn grants, and whether the player still has anything worth doing
// before ending it. Pure, so the board and its tests read the same answer.
import { canAttack, effectiveCost } from '../../utils/battleUtils.js';

// Cap the hand so unbounded draw (per-turn + draw specials) can't overflow the
// fixed-width hand layout into an unclickable, off-screen stack.
export const MAX_HAND_SIZE = 10;
// A side holds at most this many cards on the table.
export const MAX_FIELD_SIZE = 3;
// A full momentum gauge unlocks the Rally payoff.
export const MOMENTUM_MAX = 10;
export const MAX_ENERGY = 10;

// The energy a turn starts with: 3 on turn 1, one more every second turn, up
// to 10. The same number is the turn's maximum, which the rail shows as
// "2/4", so both read it from here.
export const energyForTurn = (turn) => Math.min(MAX_ENERGY, 3 + Math.floor(turn / 2));

// What a nightly modifier adds on the first turn only (Open Bar and Happy
// Ending carry `extraEnergy`). Both sides' first turns read it from here.
export const openingBonus = (modifier, turn) => (turn === 1 ? modifier?.extraEnergy || 0 : 0);

// What the player's turn starts with, and so the maximum the rail shows beside
// the energy left: the curve, the night's opening bonus and the house rule's
// energy, capped at 10. The deal, the grant at each later turn and the rail all
// read this one number. The rail used to leave the opening bonus out and said
// "4/3" on a turn that had dealt 4.
export const playerEnergyForTurn = (turn, { modifier, rule } = {}) =>
  Math.min(MAX_ENERGY, energyForTurn(turn) + openingBonus(modifier, turn) + (rule?.energy || 0));

// Chuck's opener is the first card of his shuffled deck that belongs on a
// table: a creature, or a trap (which sits face up and springs on the first
// swing at his face). A special in that place (a heal, a draw) used to be set
// there as it stood, a card with no health that no one could clear and whose
// text read as if it still had a job. Returns the deck with that card moved to
// the front (the others keep their order, so the tape and the mulligan see what
// the board does) and the card itself, or a null opener for a deck of nothing
// but specials, which then opens on an empty table.
export const openerFirst = (deck) => {
  const at = deck.findIndex((card) => card.type !== 'special');
  if (at < 0) return { deck, opener: null };
  if (at === 0) return { deck, opener: deck[0] };
  return { deck: [deck[at], ...deck.slice(0, at), ...deck.slice(at + 1)], opener: deck[at] };
};

// Would playing this card now change anything? A heal at full HP, a draw from
// an empty deck and a buff with no creature to pump are legal plays that do
// nothing; a creature or trap needs a free place on the table.
export const cardWouldDoSomething = (card, { field, health, maxHealth, deckSize }) => {
  if (card.type !== 'special') return field.length < MAX_FIELD_SIZE;
  switch (card.effect) {
    case 'heal': return health < maxHealth;
    // The card being played frees its own slot, so the hand always has room.
    case 'draw': return deckSize > 0;
    case 'buff': return field.some((c) => c.type === 'action');
    case 'topUp':
      return health < maxHealth || field.some((c) => c.type === 'action' && (c.currentHp ?? c.defense) < c.defense);
    case 'lastOrders':
      return health < maxHealth || (health <= 5 && field.some((c) => c.type === 'action'));
    case 'cutOff':
    case 'onTab':
      return true;
    default: return true;
  }
};

// Whether this card is a move right now: affordable and worth playing.
export const isUsefulPlay = (card, state) =>
  state.energy >= effectiveCost(card, state.field) && cardWouldDoSomething(card, state);

// Can the player Rally? A full gauge and a teddy to pump: Rally buffs and
// restuffs creatures only, so with none on the table it would spend the whole
// gauge on nothing. The board offers the button on exactly this, so it is never
// lit (brass) beside an End Turn that is lit because no move is left.
export const canRally = ({ momentum, field }) =>
  momentum >= MOMENTUM_MAX && field.some((c) => c.type === 'action');

// Does the player have a move left this turn? A ready attacker, a card worth
// playing, a bear whose own move can be pressed (`moves`, how many the caller
// counted with readyMoves), or a Rally. When the answer is no, End Turn becomes the board's
// primary action (Hearthstone's "no moves left").
export const hasMoveLeft = (state) =>
  state.field.some(canAttack)
  || state.hand.some((card) => isUsefulPlay(card, state))
  || (state.moves || 0) > 0
  || canRally(state);
