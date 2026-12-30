// What the Pub Brawl screens work out from a server view. Pure: no React, no
// network, no clock of its own. The engine decides and these only read what it
// said, so nothing here can make a move legal.
import { ALL_CARDS } from '@/stores/gameStore';
import { effectiveCost } from '@/utils/battleUtils';
import { moveOn } from '@/lib/moveStats';
import { refusalNotice } from '@/lib/pvp/lines';
import { TABLE, CREATE_REFUSED, CREATE_FALLBACK, ACCEPT_REFUSED, ACCEPT_FALLBACK } from './pubLines';

const SHOWN = new Map(ALL_CARDS.map((card) => [String(card.id), card]));

/**
 * A combat card with its picture's fields put back. The server deals from the
 * combat catalogue, which carries what a fight needs and nothing about how a
 * card looks (rarity, the epithet, the description), so the frame, the foil
 * and the flavor line come from the game's own table. The server's figures
 * always win: an attack raised in the match is the attack shown.
 */
export const dress = (card) => {
  const look = SHOWN.get(String(card?.id));
  if (!look) return card;
  return { ...look, ...card, rarity: look.rarity, description: look.description, epithet: look.epithet };
};

/** A saved deck's cards as the game draws them, leaving out any it no longer has. */
export const deckCards = (ids) => (Array.isArray(ids) ? ids : []).map((id) => SHOWN.get(String(id))).filter(Boolean);

const RANK = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4 };

/** The bear a deck is known by: its rarest, and of those the hardest hitter. */
export const faceOf = (cards) => (cards || [])
  .filter((card) => card.type === 'action')
  .sort((a, b) => ((RANK[b.rarity] ?? 0) - (RANK[a.rarity] ?? 0)) || (b.attack - a.attack))[0] || null;

/** The catalogue card a best-bear row names, or null when it cannot be told. */
export const bestBear = (mvp) => {
  if (!mvp?.name) return null;
  return ALL_CARDS.find((card) => card.name === mvp.name) || null;
};

// ---- The clock -----------------------------------------------------------

/**
 * How far this device's clock is behind the server's, from one view. Each view
 * says when it was made; it arrived a little later, so every sample is short
 * by the trip and the largest is the closest. Without it a phone set a minute
 * fast showed a turn as run out while the player still had it.
 */
export const clockSkew = (servedAt, receivedAt, best = null) => {
  const made = Number(servedAt);
  if (!Number.isFinite(made) || made <= 0) return best;
  const skew = made - receivedAt;
  return best === null || skew > best ? skew : best;
};

/** Whole seconds until the deadline, never under 0, or null with no deadline. */
export const secondsLeft = (deadline, now, skew = 0) => {
  if (!deadline) return null;
  const ms = new Date(deadline).getTime() - (now + (skew || 0));
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.ceil(ms / 1000));
};

export const LOW_CLOCK = 30;
export const LAST_CLOCK = 10;

/** 'calm', 'low' or 'last': how the clock is drawn. Only your own turn hurries you. */
export const clockTone = (seconds, yours) => {
  if (seconds === null || !yours) return 'calm';
  if (seconds <= LAST_CLOCK) return 'last';
  return seconds <= LOW_CLOCK ? 'low' : 'calm';
};

/**
 * What a screen reader is told about the clock, which is twice a turn and not
 * every second: once as it passes thirty and once as it passes ten. The text is
 * the same for the whole of a band, so a live region says it once.
 */
export const clockWords = (seconds, yours, opening = false) => {
  const tone = clockTone(seconds, yours);
  const what = opening ? 'opening hand' : 'turn';
  if (tone === 'last') return `${LAST_CLOCK} seconds left on your ${what}.`;
  if (tone === 'low') return `${LOW_CLOCK} seconds left on your ${what}.`;
  return '';
};

// ---- Whose move, and what is open ---------------------------------------

/** True when the server is waiting on this seat. */
export const isYours = (view) => {
  if (!view || view.phase === 'over') return false;
  return view.phase === 'mulligan' ? !view.mulliganDone : view.turn === view.you;
};

const list = (value) => (Array.isArray(value) ? value : []);

/** What this seat may do now, as sets the table can ask. */
export const openMoves = (view) => {
  const legal = view?.legal || {};
  const attackers = new Map(list(legal.attackers).map((row) => [row.id, new Set(list(row.targets))]));
  // A server from before the bears had moves sends no list of them.
  return { play: new Set(list(legal.play)), attackers, moves: new Set(list(legal.moves)), end: !!legal.end, rally: !!legal.rally };
};

/** The move a bear on the table is asked for, or null: only an activated one is pressed. */
export const pressedMove = (card) => {
  const move = moveOn(card);
  return move?.cost ? move : null;
};

/**
 * Why a bear's move is not on the server's list, as short as the strip across
 * the felt is on a narrow phone. The last is a move that is allowed and would
 * change nothing, which the server does not list either.
 */
export const moveWhy = (card, energy = 0) => {
  if (card.moveUsed === 'fight') return 'Spent for this fight.';
  if (card.moveUsed) return 'Done for this turn.';
  if (card.summoningSick) return 'Not until next turn.';
  if (card.kissed || card.hungover) return 'Not this turn.';
  const { cost } = pressedMove(card);
  return energy < cost ? `Needs ${cost} energy.` : 'Nothing there for it.';
};

/** What a hand card costs right now, and whether the table is why it is shut. */
export const handState = (card, view, moves) => {
  const field = view?.self?.field || [];
  const cost = effectiveCost(card, field);
  const open = moves.play.has(card.instanceId);
  if (open) return { cost, open, why: '' };
  if (!moves.end) return { cost, open, why: '' };
  return { cost, open, why: cost > (view?.self?.energy ?? 0) ? `Needs ${cost} energy.` : 'Your side is full.' };
};

// ---- What changed --------------------------------------------------------

/** The log lines `next` has that `prev` did not. Both are the last dozen. */
export const newLines = (prev, next) => {
  const before = list(prev);
  const after = list(next);
  if (!before.length) return after;
  for (let from = 0; from < before.length; from += 1) {
    const tail = before.slice(from);
    if (tail.length <= after.length && tail.every((line, i) => line === after[i])) return after.slice(tail.length);
  }
  return after;
};

/**
 * The numbers to float between two views of one match: `{ key, on, amount }`
 * with `on` a creature's instance id, 'self' or 'foe'. A creature that is gone
 * floats nothing, since its card has gone too; the log says it was unstuffed.
 */
export const changes = (prev, next) => {
  if (!prev || !next || prev.matchId !== next.matchId || prev.version === next.version) return [];
  const out = [];
  const add = (on, was, is) => {
    const amount = (Number(is) || 0) - (Number(was) || 0);
    if (amount) out.push({ key: `${next.version}-${on}`, on, amount });
  };
  add('foe', prev.opponent?.health, next.opponent?.health);
  add('self', prev.self?.health, next.self?.health);
  const before = new Map([...list(prev.self?.field), ...list(prev.opponent?.field)]
    .map((card) => [card.instanceId, card.currentHp]));
  for (const card of [...list(next.self?.field), ...list(next.opponent?.field)]) {
    if (card.type === 'action' && before.has(card.instanceId)) add(card.instanceId, before.get(card.instanceId), card.currentHp);
  }
  return out;
};

// ---- Fitting -------------------------------------------------------------

export const CARD_W = 96;
export const CARD_H = 144;
export const ROW_GAP = 12;
const ROW_MIN = 0.5;
const ROW_MAX = 1.4;

const round = (n) => Math.floor(n * 100) / 100;

/** The scale a row of `slots` cards takes to fit a box, in hundredths. */
export const rowZoom = (width, height, slots) => {
  if (!width || !height) return 1;
  const across = slots * CARD_W + (slots - 1) * ROW_GAP;
  return round(Math.min(ROW_MAX, Math.max(ROW_MIN, Math.min(width / across, height / CARD_H))));
};

/** The hand's scale by the height of the screen. */
export const handZoom = (height) => {
  if (!height || height >= 860) return 1;
  if (height >= 740) return 0.9;
  if (height >= 660) return 0.78;
  if (height >= 600) return 0.7;
  return 0.6;
};

export const HAND_STRIP = 44;
const HAND_GAP = 8;

/**
 * Where the hand's cards sit: `step` is how far each starts from the last, in
 * screen pixels, and `scroll` whether they still run past the edge. A card
 * shows at least 44px of itself, which is what a finger needs.
 */
export const fitHand = (width, count, zoom) => {
  const card = CARD_W * zoom;
  if (count <= 1) return { step: card + HAND_GAP, scroll: false };
  const open = card + HAND_GAP;
  if (!width || count * card + (count - 1) * HAND_GAP <= width) return { step: open, scroll: false };
  const step = (width - card) / (count - 1);
  return step >= HAND_STRIP ? { step: round(step), scroll: false } : { step: HAND_STRIP, scroll: true };
};

/**
 * A name that may be broken with a hyphen inside a long word, before a
 * consonant that starts a syllable. The strip on an overlapped card is 44px
 * wide at its narrowest, where "Consequences" came out as "Consequen" and "ces".
 */
export const softBreaks = (name) => String(name ?? '').replace(/[A-Za-z]{9,}/g, (word) => (
  word.replace(/[^aeiouy](?=[aeiou].)/gi, (letter, at) => (at < 3 ? letter : `\u00AD${letter}`))
));

// ---- The deck you brought ------------------------------------------------

/** Average cost to one place, how many of each kind, and the cards by cost. */
export const deckSummary = (cards) => {
  const rows = list(cards);
  const count = (type) => rows.filter((card) => card.type === type).length;
  const total = rows.reduce((sum, card) => sum + (Number(card.cost) || 0), 0);
  return {
    size: rows.length,
    average: rows.length ? (total / rows.length).toFixed(1) : null,
    bears: count('action'),
    specials: count('special'),
    traps: count('trap'),
    sorted: [...rows].sort((a, b) => (a.cost - b.cost) || String(a.name).localeCompare(String(b.name))),
  };
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const deckWords = ({ bears, specials, traps }) => [
  bears && plural(bears, 'bear'), specials && plural(specials, 'special'), traps && plural(traps, 'trap'),
].filter(Boolean).join(', ');

// ---- Refusals ------------------------------------------------------------

/**
 * What to say about a move that came back without a view. The shared table
 * (lib/pvp/lines.js) words what the bar refused; a call that never got there,
 * or went out with no session, was not refused by anybody.
 */
export const moveNotice = (result) => {
  if (result?.error === 'unreachable') return TABLE.unsent;
  if (result?.error === 'auth') return TABLE.signedOut;
  return refusalNotice(result);
};

const inviteNotice = (table, fallback) => (result) => {
  if (result?.error === 'unreachable' || result?.error === 'auth') return moveNotice(result);
  return result?.message || table[result?.error] || fallback;
};
export const createNotice = inviteNotice(CREATE_REFUSED, CREATE_FALLBACK);
export const acceptNotice = inviteNotice(ACCEPT_REFUSED, ACCEPT_FALLBACK);

/** A code as the server reads it, out of a code or the whole link it came in. */
export const codeFrom = (text) => {
  const raw = String(text ?? '').trim();
  const linked = /[?&]pub=([^&#\s]+)/i.exec(raw);
  return (linked ? linked[1] : raw).trim();
};

/** This seat has kept or swapped, and the other one has not. */
export const waitingOnThem = (view) => view?.phase === 'mulligan' && !!view.mulliganDone;
