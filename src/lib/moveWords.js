// A move in words. The rules line is built from the row the engine reads, so
// the card cannot promise what the fight does not do, and what a move did is
// built from what came back from the table.
import { BEAR_MOVES } from '../data/bearMoves.js';
import { KIND_LABELS, GROWTH_MAX, moveFor, moveKind } from './moves.js';
import { LOW_HP, moveOn } from './moveStats.js';

const list = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
// "That bear gets +1 attack and that bear gets +1 max HP" names it once. A part
// that already lists several bears is left whole.
const once = (parts) => parts.map((part, i) => {
  const same = /^.*? gets? /.exec(parts[i - 1] ?? '')?.[0];
  return same && !parts[i - 1].includes(' and ') && part.startsWith(same) ? part.slice(same.length) : part;
});
const upper = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const turns = (n) => (n === 1 ? '1 less energy' : `${n} less energy`);

const WHEN = {
  arrive: 'When it sits down',
  dawn: 'At the start of your turn',
  dusk: 'At the end of your turn',
  swing: 'Each time it lands a swing',
  hit: 'Each time it is hit',
  face: 'When it lands a swing at the face',
  kill: 'When it puts a bear down',
  fall: 'When it goes down',
  friendIn: 'When another of your bears sits down',
  friendOut: 'When another of your bears goes down',
};

const IF = {
  hurt: 'it is wounded',
  whole: 'it is unhurt',
  alone: 'it is your only bear',
  company: 'you have another bear out',
  crowd: 'you have three bears out',
  low: `you are at ${LOW_HP} HP or less`,
  outnumbered: 'they have more bears than you',
  quiet: 'they have no bears out',
  idle: 'it has not swung',
};

const FOES = {
  weakest: 'their weakest bear',
  strongest: 'their strongest bear',
  all: 'every bear they have out',
};

// "whoever hit it" and "the bear it hit" are the same field of the job, read
// from the two ends of a swing.
const them = (on) => (on === 'hit' ? 'the bear that hit it' : on === 'friendIn' ? 'that bear' : 'the bear it hit');

// The bear whose move it is. "It" would be whichever bear the sentence named last.
const FRIENDS = {
  self: 'this bear',
  friends: 'your other bears',
  all: 'all your bears',
  best: 'your strongest other bear',
  worst: 'your most wounded bear',
};
const plural = new Set(['friends', 'all']);

const effectWords = (row, move) => {
  const [op] = row;
  const who = op === 'rouse' ? row[1] : row[2];
  const friend = who === 'them' ? them(move.on) : FRIENDS[who || 'self'];
  const s = plural.has(who) ? '' : 's';
  switch (op) {
    case 'dmg': return row[2] === 'face'
      ? `the enemy face takes ${row[1]}`
      : `${FOES[row[2]] || them(move.on)} takes ${row[1]}`;
    case 'heal': return `you get ${row[1]} HP back`;
    case 'mend': return `${friend} get${s} ${row[1]} HP back`;
    case 'pad': return `${friend} get${s} +${row[1]} max HP`;
    case 'pump': return `${friend} get${s} +${row[1]} attack${move.max ? `, up to +${move.max}` : ''}`;
    case 'surge': return `${friend} get${s} +${row[1]} attack this turn`;
    case 'sap': return `${FOES[row[2]] || them(move.on)} loses ${row[1]} attack`;
    case 'sit': return `${FOES[row[1]] || them(move.on)} misses its next swing`;
    case 'hide': return 'this bear cannot be targeted until your next turn';
    case 'again': return 'this bear can swing again (once a turn)';
    case 'rouse': return `${friend} can swing this turn`;
    case 'draw': return row[1] === 1 ? 'you draw a card' : `you draw ${row[1]} cards`;
    case 'cut': return `their next turn has ${turns(row[1])}`;
    default: return '';
  }
};

const numberWords = (move) => {
  const parts = [];
  if (move.might) parts.push(`+${move.might} attack`);
  if (move.pack) parts.push(`+${move.pack} attack for each other bear you have out`);
  if (move.tough) parts.push(`takes ${move.tough} less from every swing, never less than 1`);
  if (move.versus) parts.push(`+${move.versus} damage to ${move.vs === 'hurt' ? 'a wounded bear' : 'a bear with more attack than it (bonuses aside)'}`);
  return parts;
};

/** What the move does, in one sentence and nothing else. */
export const moveRules = (move) => {
  if (!move) return '';
  const does = list(once((move.do || []).map((row) => effectWords(row, move))));
  if (move.cost) return `${upper(does)}.${move.once ? ' Once a fight.' : ''}`;
  if (move.on) return `${WHEN[move.on]}${move.if ? `, if ${IF[move.if]}` : ''}: ${does}.`;
  const numbers = list(numberWords(move));
  return `${move.if ? `While ${IF[move.if]}: ${numbers}` : upper(numbers)}.`;
};

/** "Activated, 2 energy" / "Passive". What kind of move it is, and its price. */
export const moveTag = (move) => {
  const label = KIND_LABELS[moveKind(move)] || '';
  return move?.cost ? `${label}, ${move.cost} energy` : label;
};

/** The whole move for a screen reader or a caption. Empty for a card with none. */
export const describeMove = (card, { playing = false } = {}) => {
  const move = playing ? moveOn(card) : moveFor(card);
  return move ? `${move.name} (${moveTag(move)}): ${moveRules(move)}` : '';
};

/**
 * What a card's face says of its move (TeddyCard's `move`): the name and which
 * of the three kinds it is. `playing` asks a card in a fight, which has a move
 * only where the fight was dealt with them (see moveOn).
 */
export const moveFace = (card, { playing = false } = {}) => {
  const move = playing ? moveOn(card) : moveFor(card);
  return move ? { name: move.name, kind: moveKind(move) } : null;
};

/**
 * The move as a caption's block: its name, and what it does with the price in
 * front of one that is pressed. Null for a card with none.
 */
export const moveCaption = (card, { playing = false } = {}) => {
  const move = playing ? moveOn(card) : moveFor(card);
  if (!move) return null;
  return { name: move.name, kind: moveKind(move), text: `${move.cost ? `${move.cost} energy: ` : ''}${moveRules(move)}` };
};

const each = (to, words) => list(to.map((row) => words(row)));

/** What one firing did, in the log's plain figures. `name` is the bear's own. */
export const moveDid = ({ did, down, name }) => {
  const parts = did.map((row) => {
    switch (row.op) {
      case 'face': return `${row.n} to the face`;
      case 'dmg': return each(row.to, (t) => `${t.n} off ${t.name}`);
      case 'heal': return `+${row.n} HP`;
      case 'mend': return each(row.to, (t) => `${t.name} gets ${t.n} HP back`);
      case 'pad': return each(row.to, (t) => `${t.name} gets +${t.n} max HP`);
      case 'pump': return each(row.to, (t) => `${t.name} gets +${t.n} attack`);
      case 'surge': return each(row.to, (t) => `${t.name} gets +${t.n} attack this turn`);
      case 'sap': return each(row.to, (t) => `${t.name} loses ${t.n} attack`);
      case 'sit': return each(row.to, (t) => `${t.name} misses the next swing`);
      case 'hide': return `${name} drops out of sight`;
      case 'again': return `${name} can swing again`;
      case 'rouse': return `${list(row.to.map((t) => t.name))} can swing now`;
      case 'draw': return row.n === 1 ? 'one card drawn' : `${row.n} cards drawn`;
      case 'cut': return `${row.n} less energy next turn`;
      default: return '';
    }
  }).filter(Boolean);
  const fell = down?.length ? ` ${list(down.map((d) => d.name))} ${down.length === 1 ? 'goes' : 'go'} down.` : '';
  // Two effects, one of them on several bears: "1 off Ann and 2 off Bo, and +2 HP".
  const told = parts.some((part) => part.includes(' and ')) ? parts.join(', and ') : list(once(parts));
  return `${upper(told)}.${fell}`;
};

/** One firing as a line of a fight's log: whose, which move, and what it did. */
export const moveLine = (one) => `${one.name}: ${BEAR_MOVES[one.move].name}. ${moveDid(one)}`;

export { GROWTH_MAX };
