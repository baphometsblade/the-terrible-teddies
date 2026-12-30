// A bear's own move: what it is, when it goes off, what it does and how it is
// said. Pure. No clock and no chance: every target is picked by the table as it
// stands, so a press shows what it will do and a replay does it again.
//
// Three kinds, from the shape of the row and never from a label beside it:
//   passive      always on, or comes round by itself (its turn, its swing)
//   conditional  waits for something: a kill, a friend, a bad night
//   activated    waits for you. It costs energy, once a turn
//
// Every rule set that plays a fight calls the hooks below (houseBattle.js,
// combat/engine.js, the board's own rules, utils/battleSim.js) and hands them
// the same thing: two sides, `me` for whoever is acting and `foe` for the other.
import { BEAR_MOVES } from '../data/bearMoves.js';
import { canAttack, effectiveAttack } from '../utils/battleUtils.js';
import { LOW_HP, moveOn, OWN_CONDITIONS } from './moveStats.js';

/**
 * Which set of moves a stored fight was played with. A log keeps this number
 * and is walked again against the rows below, so a move that has been in a real
 * fight is not edited in place: see moveBook.test.js.
 */
export const MOVE_BOOK = 1;

const HAND_MAX = 10;
// The most a move that comes round again may add to one bear, like Whiskey's.
export const GROWTH_MAX = 3;

const has = (key) => Object.prototype.hasOwnProperty.call(BEAR_MOVES, key);

/** The move a bear has on its card, in a fight or out of one. Null for a trap or a special. */
export const moveFor = (card) => {
  if (!card || (card.type !== undefined && card.type !== 'action')) return null;
  const key = String(card.id);
  return has(key) ? BEAR_MOVES[key] : null;
};

/** A copy that plays with its move. Only a fight stamps one. */
export const stampMove = (card) => (moveFor(card) ? { ...card, move: String(card.id) } : card);

// Things that keep happening while the bear stands there, without being asked.
const ALWAYS = new Set(['dawn', 'dusk', 'swing', 'hit']);

export const moveKind = (move) => {
  if (!move) return null;
  if (move.cost) return 'activated';
  if (move.if || move.vs) return 'conditional';
  return !move.on || ALWAYS.has(move.on) ? 'passive' : 'conditional';
};

export const KIND_LABELS = { passive: 'Passive', conditional: 'Conditional', activated: 'Activated' };

// --- What it does -----------------------------------------------------------

const hpOf = (card) => card.currentHp ?? card.defense ?? 0;
const isBear = (card) => card.type === 'action';
const seen = (card) => isBear(card) && !card.stealthActive;
const sitsOut = (card) => !!(card.hungover || card.kissed);

const least = (list, rank) => list.reduce((best, card) => {
  if (!best) return card;
  const a = rank(card);
  const b = rank(best);
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] < b[i] ? card : best;
  return best;
}, null);

const weakest = (list) => least(list, (c) => [hpOf(c), -(c.attack || 0)]);
// By the figure on the badge, with whatever the rest of its side adds to it.
const strongest = (list, side) => least(list, (c) => [-effectiveAttack(c, side.field, { health: side.hp }), hpOf(c)]);
const mostHurt = (list) => least(list, (c) => [hpOf(c) - (c.defense || 0)]);

const CONDITIONS = {
  ...OWN_CONDITIONS,
  low: (_card, _field, health) => health > 0 && health <= LOW_HP,
  outnumbered: (_card, field, _health, foeField) => (
    foeField.filter(isBear).length > field.filter(isBear).length
  ),
  quiet: (_card, _field, _health, foeField) => !foeField.some(isBear),
  idle: (card) => !card.hasAttacked,
};

const swapIn = (side, next) => {
  side.field = side.field.map((card) => (card.instanceId === next.instanceId ? next : card));
};

// Whom an effect lands on, picked now. `job.other` is the bear the moment was
// about: the one it hit, the one that hit it, the one that just sat down.
const pickFoes = (at, side, job, fits = () => true) => {
  if (at === 'them') {
    const one = side.field.find((card) => card.instanceId === job.other);
    return one && isBear(one) && fits(one) ? [one] : [];
  }
  const list = side.field.filter((card) => seen(card) && fits(card));
  if (at === 'all') return list;
  const one = at === 'strongest' ? strongest(list, side) : weakest(list);
  return one ? [one] : [];
};

const pickFriends = (who, side, job, fits = () => true) => {
  const list = side.field.filter((card) => isBear(card) && fits(card));
  if (who === 'self') return list.filter((card) => card.instanceId === job.id);
  if (who === 'them') return list.filter((card) => card.instanceId === job.other);
  if (who === 'all') return list;
  const rest = list.filter((card) => card.instanceId !== job.id);
  if (who === 'friends') return rest;
  const one = who === 'worst' ? mostHurt(list) : strongest(rest, side);
  return one ? [one] : [];
};

const named = (card, n) => ({ id: card.instanceId, name: card.name, ...(n === undefined ? {} : { n }) });

// One effect on the table. Says what really happened, or null when nothing did.
const EFFECTS = {
  dmg([, n, at], { theirs }, job) {
    if (at === 'face') {
      const dealt = Math.min(theirs.hp, n);
      if (dealt <= 0) return null;
      theirs.hp -= dealt;
      return { op: 'face', n: dealt };
    }
    const hit = pickFoes(at, theirs, job).map((card) => {
      const dealt = Math.min(hpOf(card), n);
      swapIn(theirs, { ...card, currentHp: hpOf(card) - dealt });
      return named(card, dealt);
    });
    return hit.length ? { op: 'dmg', to: hit } : null;
  },
  heal([, n], { mine }) {
    const gained = Math.min(n, mine.maxHp - mine.hp);
    if (gained <= 0) return null;
    mine.hp += gained;
    return { op: 'heal', n: gained };
  },
  mend([, n, who], { mine }, job) {
    const wounded = (card) => hpOf(card) < (card.defense || 0);
    const to = pickFriends(who, mine, job, wounded).map((card) => {
      const gained = Math.min(n, card.defense - hpOf(card));
      swapIn(mine, { ...card, currentHp: hpOf(card) + gained });
      return named(card, gained);
    });
    return to.length ? { op: 'mend', to } : null;
  },
  pad([, n, who = 'self'], { mine }, job) {
    const to = pickFriends(who, mine, job).map((card) => {
      swapIn(mine, { ...card, defense: (card.defense || 0) + n, currentHp: hpOf(card) + n });
      return named(card, n);
    });
    return to.length ? { op: 'pad', to } : null;
  },
  pump([, n, who], { mine }, job, move) {
    const actor = mine.field.find((card) => card.instanceId === job.id);
    const left = move.max ? move.max - (actor?.moveGrowth || 0) : n;
    const by = Math.min(n, left);
    if (by <= 0) return null;
    const to = pickFriends(who, mine, job).map((card) => {
      swapIn(mine, { ...card, attack: (card.attack || 0) + by });
      return named(card, by);
    });
    if (!to.length) return null;
    if (move.max) {
      const now = mine.field.find((card) => card.instanceId === job.id);
      if (now) swapIn(mine, { ...now, moveGrowth: (now.moveGrowth || 0) + by });
    }
    return { op: 'pump', to };
  },
  // Attack for this turn only: worth something to a bear that can still swing.
  surge([, n, who], { mine }, job) {
    const to = pickFriends(who, mine, job, canAttack).map((card) => {
      swapIn(mine, { ...card, surge: (card.surge || 0) + n });
      return named(card, n);
    });
    return to.length ? { op: 'surge', to } : null;
  },
  sap([, n, at], { theirs }, job) {
    const to = pickFoes(at, theirs, job, (card) => (card.attack || 0) > 0).map((card) => {
      const off = Math.min(card.attack, n);
      swapIn(theirs, { ...card, attack: card.attack - off });
      return named(card, off);
    });
    return to.length ? { op: 'sap', to } : null;
  },
  sit([, at], { theirs }, job) {
    const to = pickFoes(at, theirs, job, (card) => !sitsOut(card)).map((card) => {
      swapIn(theirs, { ...card, hungover: true });
      return named(card);
    });
    return to.length ? { op: 'sit', to } : null;
  },
  hide(_row, { mine }, job) {
    const to = pickFriends('self', mine, job, (card) => !card.stealthActive).map((card) => {
      swapIn(mine, { ...card, stealthActive: true });
      return named(card);
    });
    return to.length ? { op: 'hide', to } : null;
  },
  again(_row, { mine }, job) {
    const to = pickFriends('self', mine, job, (card) => card.hasAttacked && !card.movedAgain).map((card) => {
      swapIn(mine, { ...card, hasAttacked: false, movedAgain: true });
      return named(card);
    });
    return to.length ? { op: 'again', to } : null;
  },
  rouse([, who], { mine }, job) {
    const out = (card) => !card.hasAttacked && (card.summoningSick || sitsOut(card));
    const to = pickFriends(who, mine, job, out).map((card) => {
      swapIn(mine, { ...card, summoningSick: false, hungover: false, kissed: false });
      return named(card);
    });
    return to.length ? { op: 'rouse', to } : null;
  },
  // Chuck keeps no hand, so a draw is nothing to him, as every other draw is.
  draw([, n], { mine }) {
    if (!Array.isArray(mine.hand) || !Array.isArray(mine.deck)) return null;
    const drawn = mine.deck.slice(0, Math.max(0, Math.min(n, HAND_MAX - mine.hand.length)));
    if (!drawn.length) return null;
    mine.hand = [...mine.hand, ...drawn];
    mine.deck = mine.deck.slice(drawn.length);
    return { op: 'draw', n: drawn.length };
  },
  cut([, n], { theirs }) {
    theirs.cut = (theirs.cut || 0) + n;
    return { op: 'cut', n };
  },
};

export const EFFECT_NAMES = Object.freeze(Object.keys(EFFECTS));

const OTHER = { me: 'foe', foe: 'me' };

/**
 * Walk what is waiting to go off until nothing is. A bear does its move once
 * for each kind of moment in one walk, so two bears that set each other off
 * stop there, and a side with no health left ends it. A friend going down is a
 * moment for each friend, and there are only so many of those.
 */
const walk = (table, jobs) => {
  const sides = { me: { ...table.me }, foe: { ...table.foe } };
  const fired = [];
  const done = new Set();
  const queue = [...jobs];
  while (queue.length && sides.me.hp > 0 && sides.foe.hp > 0) {
    const job = queue.shift();
    const tag = `${job.id}:${job.on}${job.on === 'friendOut' ? `:${job.other}` : ''}`;
    if (done.has(tag)) continue;
    const mine = sides[job.who];
    const theirs = sides[OTHER[job.who]];
    const onTable = mine.field.find((card) => card.instanceId === job.id);
    // A bear that has gone down still does the move it goes down with, and
    // still answers the swing that did it.
    const card = onTable || (job.on === 'fall' || job.on === 'hit' ? job.card : null);
    const move = moveOn(card);
    if (!move || (job.on === 'use' ? !move.cost : move.on !== job.on)) continue;
    if (move.if && !CONDITIONS[move.if](card, mine.field, mine.hp, theirs.field)) continue;
    done.add(tag);

    const did = [];
    for (const row of move.do) {
      const one = EFFECTS[row[0]](row, { mine, theirs }, job, move);
      if (one) did.push(one);
    }
    if (!did.length) continue;

    const fell = [];
    for (const who of [OTHER[job.who], job.who]) {
      const side = sides[who];
      const down = side.field.filter((c) => isBear(c) && hpOf(c) <= 0);
      if (!down.length) continue;
      side.field = side.field.filter((c) => !down.includes(c));
      fell.push(...down);
      queue.push(...fallen(side, who, down));
    }
    fired.push({
      mine: job.who === 'me',
      id: card.instanceId,
      name: card.name,
      move: card.move,
      did,
      down: fell.map((c) => named(c)),
      // The table right after this one, for a board that shows them one by one.
      table: { me: { field: sides.me.field, hp: sides.me.hp }, foe: { field: sides.foe.field, hp: sides.foe.hp } },
    });
  }
  return { me: sides.me, foe: sides.foe, fired };
};

// The bears that go down, then the ones left to see it, once for each.
const fallen = (side, who, down) => [
  ...down.map((card) => ({ who, id: card.instanceId, on: 'fall', card })),
  ...down.flatMap((lost) => side.field.filter(isBear)
    .map((card) => ({ who, id: card.instanceId, on: 'friendOut', other: lost.instanceId }))),
];

const quietly = (table) => ({ me: table.me, foe: table.foe, fired: [] });

/** Nobody on the table is playing with a move, so there is nothing to walk. */
const plain = (table) => ![...table.me.field, ...table.foe.field].some((card) => card.move != null);

/** A bear has just sat down on `me`'s side, and its keyword has settled. */
export const onArrive = (table, instanceId) => {
  if (plain(table)) return quietly(table);
  const others = table.me.field.filter((card) => isBear(card) && card.instanceId !== instanceId);
  return walk(table, [
    { who: 'me', id: instanceId, on: 'arrive' },
    ...others.map((card) => ({ who: 'me', id: card.instanceId, on: 'friendIn', other: instanceId })),
  ]);
};

/**
 * `me`'s attacker has swung at `target` (the bear as it was before the hit).
 * The fields already show the hit: a target that went down is off the table.
 */
export const onSwing = (table, attacker, target) => {
  if (plain(table) && attacker.move == null && target.move == null) return quietly(table);
  const down = !table.foe.field.some((card) => card.instanceId === target.instanceId);
  return walk(table, [
    { who: 'me', id: attacker.instanceId, on: 'swing', other: target.instanceId },
    ...(down ? [{ who: 'me', id: attacker.instanceId, on: 'kill' }] : []),
    { who: 'foe', id: target.instanceId, on: 'hit', other: attacker.instanceId, card: target },
    ...(down ? fallen(table.foe, 'foe', [target]) : []),
  ]);
};

/** `me`'s attacker has hit the face, with nothing sprung on the way. */
export const onFace = (table, attacker) => (plain(table) ? quietly(table) : walk(table, [
  { who: 'me', id: attacker.instanceId, on: 'swing' },
  { who: 'me', id: attacker.instanceId, on: 'face' },
]));

const wholeSide = (table, on) => (plain(table) ? quietly(table) : walk(
  table,
  table.me.field.filter(isBear).map((card) => ({ who: 'me', id: card.instanceId, on })),
));

/** `me`'s turn starts: drawn, paid up, about to choose. */
export const onDawn = (table) => wholeSide(table, 'dawn');

/** `me`'s turn ends: everyone who was going to swing has, and nobody is readied yet. */
export const onDusk = (table) => wholeSide(table, 'dusk');

/** Why this bear cannot do its move now, as a toast's words, or null when it can. */
export const describeCantMove = (card, { energy = 0 } = {}) => {
  const move = moveOn(card);
  if (!move?.cost) return { title: 'Nothing to press', description: `${card?.name ?? 'It'} does its own thing in its own time.` };
  if (card.moveUsed === 'fight') return { title: 'Once was enough', description: `${move.name} is a one-time thing. ${card.name} meant it.` };
  if (card.moveUsed) return { title: 'Give it a minute', description: `${card.name} has done ${move.name} this turn.` };
  if (card.summoningSick) return { title: 'Still finding the floor', description: `${card.name} only just staggered in. ${move.name} is for your next turn.` };
  if (card.kissed) return { title: 'Still blushing', description: `${card.name} was kissed, and cannot do anything this turn.` };
  if (card.hungover) return { title: 'Sleeping it off', description: `${card.name} is hungover, and cannot do anything this turn.` };
  if (energy < move.cost) return { title: 'Not enough energy!', description: `${move.name} costs ${move.cost}. You have ${energy}.` };
  return null;
};

/**
 * `me` presses a bear's move. Answers null when it is not allowed or would
 * change nothing, so energy is never spent on nothing; otherwise the table
 * after it, with the energy gone and the bear marked.
 */
export const doMove = (table, instanceId) => {
  const card = table.me.field.find((row) => row.instanceId === instanceId);
  if (!card || describeCantMove(card, table.me)) return null;
  const move = moveOn(card);
  const me = { ...table.me, energy: table.me.energy - move.cost };
  me.field = me.field.map((row) => (
    row.instanceId === instanceId ? { ...row, moveUsed: move.once ? 'fight' : 'turn' } : row
  ));
  const after = walk({ me, foe: table.foe }, [{ who: 'me', id: instanceId, on: 'use' }]);
  return after.fired.length ? after : null;
};

/** The bears of `me`'s whose move could be pressed now and would do something. */
export const readyMoves = (table) => table.me.field.filter((card) => doMove(table, card.instanceId));

// What a table is worth to `me`, for Chuck's choice of which move to press.
const worth = ({ me, foe }) => {
  if (foe.hp <= 0) return 1000;
  if (me.hp <= 0) return -1000;
  const bears = (side) => side.field.filter(isBear).reduce((sum, card) => (
    sum + 1 + (card.attack || 0) + hpOf(card) + (canAttack(card) ? (card.surge || 0) : 0)
      - (sitsOut(card) ? (card.attack || 0) : 0) + (card.stealthActive ? 1 : 0)
  ), 0);
  return bears(me) - bears(foe) + (me.hp - foe.hp) * 0.7 - (me.cut || 0) + (foe.cut || 0) * 1.2;
};

/** The press that leaves `me` best off, or null when none would help. `fired[0].id` is whose. */
export const bestPress = (table) => {
  const best = table.me.field
    .map((card) => doMove(table, card.instanceId))
    .filter(Boolean)
    .reduce((top, one) => (!top || worth(one) > worth(top) ? one : top), null);
  return best && worth(best) > worth(table) ? best : null;
};

// A press can put its own side out: it drops a bear, and that bear's friend
// takes it out on whoever did it.
const survives = (one) => (one && (one.me.hp > 0 || one.foe.hp <= 0) ? one : null);

/**
 * Chuck and a ghost press moves with whatever energy the cards left. On Easy he
 * never thinks to: what his bears do by themselves is lesson enough. Normal goes
 * down the line, and stops short only of a press that would finish him. Hard
 * reads the table and takes the best each time, or none that would not help.
 */
export const pressMoves = (table, difficulty = 'normal') => {
  let now = table;
  const fired = [];
  const cap = difficulty === 'easy' ? 0 : now.me.field.length;
  for (let n = 0; n < cap; n += 1) {
    const at = now;
    const next = difficulty === 'hard'
      ? bestPress(at)
      : at.me.field.reduce((done, card) => done || survives(doMove(at, card.instanceId)), null);
    if (!next) break;
    fired.push(...next.fired);
    now = { me: next.me, foe: next.foe };
    if (now.me.hp <= 0 || now.foe.hp <= 0) break;
  }
  return { me: now.me, foe: now.foe, fired };
};

/**
 * What the firings add to each side's own count of the fight, in the terms the
 * board and the server already keep: damage to bears and to the face, health
 * got back, and what the other side's face lost.
 */
export const tallyMoves = (fired) => {
  const sum = { me: { dealt: 0, healed: 0, face: 0 }, foe: { dealt: 0, healed: 0, face: 0 } };
  for (const { mine, did } of fired) {
    const own = mine ? sum.me : sum.foe;
    for (const row of did) {
      if (row.op === 'heal') own.healed += row.n;
      if (row.op === 'dmg') own.dealt += row.to.reduce((n, t) => n + t.n, 0);
      if (row.op === 'face') { own.dealt += row.n; own.face += row.n; }
    }
  }
  return sum;
};
