// The coach: a player's first two fights, one short line at a time, about what
// is really on the table. Pure (no store, no React), so the board, the tests
// and the browser specs read the same answer.
//
//   coachStep(table)  what to say now, and which thing on the board it means
//   coachLine(step)   the words
//   the device key    who still gets a coach (two fights, or sent away for good)
//
// The one promise it makes: it never tells a player to do something the rules
// then refuse. So it decides nothing by itself. What can be played, who can
// swing and who can be hit come from the functions the board and the fight
// engine use (turn.js, battleUtils.js), and coach.test.js plays whole fights by
// doing exactly as it is told.

import {
  canAttack, canSwingFace, effectiveAttack, effectiveCost, getValidTargets, resolveCreatureHit,
} from '../utils/battleUtils.js';
import { canRally, hasMoveLeft, isUsefulPlay } from '../components/GameBoard/turn.js';
import { bestPress } from './moves.js';
import { moveOn } from './moveStats.js';
import { browserLocalStorage } from './safeStorage.js';

/* ------------------------------------------------------------------ words */

// `say` is the instruction: plain, true, and the only part a screen reader is
// told about. `aside` is the company it keeps, one voice to a line: the House
// ('house', deadpan, no exclamation marks) or Chuck ('chuck', the only one with
// CAPS). An aside never carries a rule, so losing it on a small phone loses
// nothing. The bar gives each a fixed room; coach.test.js measures every line
// against it with the longest name the catalog can put in it.
export const SAY_MAX = 68;
export const ASIDE_MAX = 44;
// Capitals are wide, and his name goes in front.
export const SHOUT_MAX = 33;

const house = (text) => ({ voice: 'house', text });
const chuck = (text) => ({ voice: 'chuck', text });

export const COACH_LINES = {
  // The opening hand.
  keep: {
    say: 'Press Keep hand. You can afford {n} now.',
    aside: [house('Keep the easy ones. Everybody does.'), chuck("SHOW ME YOURS. SLOWLY.")],
  },
  keepAny: {
    say: 'Press Keep hand. Nothing here is worth throwing back.',
    aside: [house('Not a looker among them. They try harder.')],
  },
  tossDear: {
    say: 'Tap {n} to throw it back. It costs too much.',
    aside: [house('High maintenance. You know the type.'), chuck('THROW IT TO ME. I CAN AFFORD IT.')],
  },
  tossIdle: {
    say: 'Tap {n} to throw it back. Get a bear first.',
    aside: [house('Accessories later. Company first.')],
  },
  swap: {
    say: 'Press Swap {k}. You get to do this once.',
    aside: [house('Nobody is offended. It happens to everyone.'), chuck('TOO BIG? I HEAR THAT A LOT.')],
  },

  // Playing a card.
  play: {
    say: 'Play {n}. It costs {c}, you have {e}.',
    aside: [
      house('Cheap, willing and already in your hand.'),
      chuck('PUT IT WHERE I CAN SEE IT.'),
      house('It likes being put down firmly.'),
      chuck('FINALLY. SOMETHING WITH LEGS.'),
    ],
  },
  trap: {
    say: 'Play {n}. It bites the first to swing at you.',
    aside: [house('Legs crossed, teeth out, smiling.'), chuck('THAT LOOKS FUN. WHAT IS IT?')],
  },
  draw: {
    say: 'Play {n}. It draws from your deck.',
    aside: [house('More is more. Ask anyone at this bar.')],
  },
  heal: {
    say: 'Play {n}. You are hurt, and it heals you.',
    aside: [house('Fresh stuffing. Try to relax.'), chuck("GETTING FILLED? DON'T MIND ME.")],
  },
  buff: {
    say: 'Play {n}. It makes your bears hit harder.',
    aside: [house('They will all stand up straighter.')],
  },
  again: {
    say: 'Tap {n} again to put it on the table.',
    aside: [house('Holding it is not the same as using it.'), chuck("DON'T JUST FONDLE IT.")],
  },

  // Swinging.
  pick: {
    say: '{n} is ready. Tap it, then tap who it hits.',
    aside: [
      house('Rested, stiff and in a mood.'),
      chuck("OOH. THAT ONE'S UP."),
      house('It has been staring at him all night.'),
    ],
  },
  victim: {
    say: 'Now pick a victim. Tap {t}.',
    aside: [house('Pick anyone. This is not a relationship.'), chuck("NOT THAT ONE. I'M USING THAT ONE.")],
  },
  bouncer: {
    say: '{t} is guarding the rest. Hit that one first.',
    aside: [house('Paid by the hour to be in the way.'), chuck('MY BIG FRIEND GETS YOU FIRST.')],
  },
  blind: {
    say: '{n} picks its own victim. Tap any of them.',
    aside: [house('Eleven drinks in. Its aim went home at six.')],
  },
  face: {
    say: 'Nobody is in the way. Tap Attack Directly to hit Chuck.',
    aside: [house('No bears between you. Very intimate.'), chuck("WELL? I'M WIDE OPEN OVER HERE.")],
  },
  springTrap: {
    say: 'Tap Strike. His trap goes off and costs you {k}.',
    aside: [house('Only teeth. You have paid for worse.')],
  },
  cancelQuick: {
    say: 'Press Cancel. {n} can hit Chuck next turn.',
    aside: [house('Even a Quickie needs a minute for him.')],
  },
  cancelTrap: {
    say: 'Press Cancel. That trap costs {k} and you are on {h}.',
    aside: [house('Not with that in there.')],
  },

  // A bear's own move: which bear, then the button.
  move: {
    say: 'Tap {n}, then press {m}.',
    aside: [
      house('Everyone here has one trick. Some take tips.'),
      chuck('NOT THAT. ANYTHING BUT THAT.'),
    ],
  },
  press: {
    say: 'Press {m}. It costs {c}, you have {e}.',
    aside: [house('It has been waiting for somebody to ask.'), chuck('PRESS IT AGAIN. PRESS IT HARDER.')],
  },
  rally: {
    say: 'Momentum is full. Press Rally to heal and hit harder.',
    aside: [house('All of them up at once. Loudly.'), chuck('WHY ARE THEY ALL STANDING UP?')],
  },

  // Last call: somebody is on 5 or less.
  lastWin: {
    say: 'Chuck is on {h}. Tap {n} and swing.',
    aside: [house('He is nearly out of stuffing. Be thorough.'), chuck('I CAN GO AGAIN. GIVE ME A MINUTE.')],
  },
  lastHeal: {
    say: 'Last call: you are on {h}. Play {n} and heal.',
    aside: [house('You are leaking on the seat.')],
  },
  lastWall: {
    say: 'You are on {h}. Play {n} to block him.',
    aside: [house('Let somebody else take it for a while.')],
  },

  // Nothing (more) to do.
  sat: {
    say: '{n} just sat down, no swinging yet. End Turn.',
    aside: [house('Nobody performs until the seat is warm.'), chuck('MINE NEEDS A MINUTE TOO. OR TEN.')],
  },
  sore: {
    say: '{n} sits this turn out. Press End Turn.',
    aside: [house('Regrets, mostly. Let it lie there.')],
  },
  end: {
    say: 'Nothing left to do. Press End Turn.',
    aside: [house('Finished already. He is used to that.'), chuck('DONE ALREADY? THEY ALL ARE.')],
  },
  saving: {
    say: 'Save {n} for when you need it. Press End Turn.',
    aside: [house('Anticipation. It is most of the fun.')],
  },
  chuck: {
    say: "Chuck's turn. Just watch.",
    aside: [
      house('He narrates the whole way through. Sorry.'),
      chuck('MY TURN. EYES UP HERE.'),
      house('Some people pay extra to watch.'),
    ],
  },
};

/** What the dismissal says: that it is for good, and the way back. */
export const COACH_AWAY = {
  title: 'Coach sent home',
  description: 'For good. "Replay the lesson" in How to play brings it back.',
};

// "Sgt. Snuggles, Dishonorable" is one bear and two lines of text. The part
// before the comma is what the card's own strip has room for as well.
export const coachName = (card) => String(card?.name || 'that one').split(',')[0].trim();

const fill = (template, words) => template.replace(/\{(\w)\}/g, (_, key) => String(words[key] ?? ''));

/** The words for a step: `{ say, aside: { voice, text } | null }`. */
export const coachLine = (step) => {
  const row = step && COACH_LINES[step.id];
  if (!row) return null;
  const pool = row.aside;
  const at = pool.length ? Math.abs(Math.trunc(step.beat || 0)) % pool.length : 0;
  return { say: fill(row.say, step.words || {}), aside: pool[at] ?? null };
};

/* --------------------------------------------------------------- decision */

// Below this much missing, a heal is mostly spilled. The rules allow it, and
// the board lights it, but it is not what a coach would call a good idea.
const HURT = 5;
// Duplicated from gameStore's LAST_CALL_HP, which this file cannot import
// without the store. coach.test.js holds the two together.
export const COACH_LAST_CALL = 5;

const isBear = (card) => card.type === 'action';
const HEALS = ['heal', 'topUp', 'lastOrders'];

// The board's own test for "worth playing", minus a heal that would spill.
const worthPlaying = (table) => table.hand.filter((card) => {
  if (!isUsefulPlay(card, table)) return false;
  if (card.type === 'special' && HEALS.includes(card.effect)) return table.maxHealth - table.health >= HURT;
  return true;
});

const statsOf = (card) => (card.attack || 0) + (card.defense || 0);
const biggest = (cards, field) => [...cards].sort((a, b) => (
  effectiveCost(b, field) - effectiveCost(a, field) || statsOf(b) - statsOf(a)
))[0] ?? null;

const PLAY_ORDER = ['buff', 'draw'];
// Bears first: they block, and nothing else swings. Then what helps the ones
// already sitting there, then a trap, then the rest.
const bestPlay = (table) => {
  const cards = worthPlaying(table);
  const bears = cards.filter(isBear);
  if (bears.length) return biggest(bears, table.field);
  const special = cards.filter((c) => c.type === 'special');
  return special.find((c) => HEALS.includes(c.effect))
    ?? PLAY_ORDER.map((effect) => special.find((c) => c.effect === effect)).find(Boolean)
    ?? cards.find((c) => c.type === 'trap')
    ?? cards[0]
    ?? null;
};

const playId = (card) => {
  if (card.type === 'trap') return 'trap';
  if (HEALS.includes(card.effect)) return 'heal';
  if (card.type === 'special' && PLAY_ORDER.includes(card.effect)) return card.effect;
  return 'play';
};

const strengthOf = (card, table) => effectiveAttack(card, table.field, { health: table.health });

// Who is worth hitting first: one that dies of it, else the one nearest to it.
const bestVictim = (attacker, targets, table) => {
  const hits = targets.map((target) => ({
    target,
    kills: resolveCreatureHit(attacker, target, table.field, table.bonus || 0, { health: table.health }).survivor == null,
  }));
  hits.sort((a, b) => (
    Number(b.kills) - Number(a.kills)
    || (a.kills ? (b.target.attack || 0) - (a.target.attack || 0) : 0)
    || (a.target.currentHp ?? a.target.defense ?? 0) - (b.target.currentHp ?? b.target.defense ?? 0)
  ));
  return hits[0].target;
};

const trapOf = (table) => table.foes.find((card) => card.type === 'trap') ?? null;
const biteOf = (trap) => trap.amount || 3;

// The bear to swing with, or null when none has anyone it may hit. Springing a
// trap that would finish the player is legal, and is not advice.
const bestAttacker = (table) => {
  const ready = table.field.filter(canAttack);
  const byStrength = (list) => [...list].sort((a, b) => strengthOf(b, table) - strengthOf(a, table));
  if (getValidTargets(table.field, table.foes).length > 0) return byStrength(ready)[0] ?? null;
  const able = byStrength(ready.filter(canSwingFace));
  const trap = trapOf(table);
  if (!trap) return able[0] ?? null;
  // Somebody has to set it off. The weakest one loses the least by it.
  return biteOf(trap) < table.health ? able[able.length - 1] ?? null : null;
};

const onHand = (card) => ({ kind: 'hand', id: card.instanceId });
const onTable = (card) => ({ kind: 'field', id: card.instanceId });
const onButton = (id) => ({ kind: 'button', id });

const openingStep = (table) => {
  const { hand, picked, energy } = table;
  if (picked > 0) return { id: 'swap', target: onButton('swap'), words: { k: picked } };
  if (hand.length === 0) return null;
  const costOf = (card) => effectiveCost(card, []);
  const dear = [...hand].filter((card) => costOf(card) >= energy + 2).sort((a, b) => costOf(b) - costOf(a))[0];
  if (dear) return { id: 'tossDear', target: onHand(dear), words: { n: coachName(dear) } };
  const early = biggest(hand.filter((card) => isBear(card) && costOf(card) <= energy), []);
  if (early) return { id: 'keep', target: onButton('keep'), words: { n: coachName(early) } };
  const idle = biggest(hand.filter((card) => !isBear(card)), []);
  if (idle) return { id: 'tossIdle', target: onHand(idle), words: { n: coachName(idle) } };
  return { id: 'keepAny', target: onButton('keep'), words: {} };
};

const targetingStep = (table) => {
  const attacker = table.attacker;
  const n = coachName(attacker);
  const targets = getValidTargets(table.field, table.foes);
  if (targets.length > 0) {
    if (attacker.ability === 'blackout') return { id: 'blind', target: onTable(targets[0]), words: { n } };
    const victim = bestVictim(attacker, targets, table);
    const shut = table.foes.some((card) => card.type !== 'trap' && !card.stealthActive && !targets.includes(card));
    return { id: shut ? 'bouncer' : 'victim', target: onTable(victim), words: { t: coachName(victim), n } };
  }
  if (!canSwingFace(attacker)) return { id: 'cancelQuick', target: onButton('cancel'), words: { n } };
  const trap = trapOf(table);
  if (!trap) return { id: 'face', target: { kind: 'face' }, words: { n } };
  if (biteOf(trap) >= table.health) {
    return { id: 'cancelTrap', target: onButton('cancel'), words: { k: biteOf(trap), h: table.health } };
  }
  return { id: 'springTrap', target: { kind: 'face' }, words: { k: biteOf(trap) } };
};

const closingStep = (table) => {
  const end = onButton('end');
  if (hasMoveLeft(table)) {
    const kept = table.hand.find((card) => isUsefulPlay(card, table));
    if (kept) return { id: 'saving', target: end, words: { n: coachName(kept) } };
    return { id: 'end', target: end, words: {} };
  }
  const fresh = table.field.filter((card) => isBear(card) && card.summoningSick && !card.hasAttacked && !canAttack(card));
  if (fresh.length) {
    const last = fresh[fresh.length - 1];
    return { id: 'sat', target: end, about: onTable(last), words: { n: coachName(last) } };
  }
  const sore = table.field.find((card) => isBear(card) && !card.hasAttacked && !canAttack(card));
  if (sore) return { id: 'sore', target: end, about: onTable(sore), words: { n: coachName(sore) } };
  return { id: 'end', target: end, words: {} };
};

/** The press the coach would make on this table (moves.js's two seats), or null. */
export const coachPress = (seats) => {
  const id = bestPress(seats)?.fired[0].id;
  const bear = id && seats.me.field.find((card) => card.instanceId === id);
  if (!bear) return null;
  const move = moveOn(bear);
  return { instanceId: id, name: bear.name, move: move.name, cost: move.cost };
};

// The bear in hand and the move worth pressing are the same one.
const pressStep = ({ press, energy }) => (
  { id: 'press', target: onButton('move'), words: { n: coachName(press), m: press.move, c: press.cost, e: energy } }
);

// The bear whose swing would end it now, with nothing of Chuck's in the way.
const finisher = (table) => {
  if (getValidTargets(table.field, table.foes).length > 0 || trapOf(table)) return null;
  const attacker = bestAttacker(table);
  return attacker && strengthOf(attacker, table) + (table.bonus || 0) >= table.foeHealth ? attacker : null;
};

const mainStep = (table) => {
  const facts = (card) => ({
    n: coachName(card), c: effectiveCost(card, table.field), e: table.energy, h: table.health,
  });
  const play = bestPlay(table);
  const attacker = bestAttacker(table);
  const faceOpen = getValidTargets(table.field, table.foes).length === 0 && !trapOf(table);
  const chuckLow = table.foeHealth <= COACH_LAST_CALL && faceOpen && attacker;
  const swingAtHim = () => ({
    id: 'lastWin', target: onTable(attacker), words: { n: coachName(attacker), h: table.foeHealth },
  });

  // A swing that ends it comes before anything else on the table.
  if (chuckLow && finisher(table)) return swingAtHim();

  // A finger's first tap lifts a card and the second plays it.
  const lifted = table.raisedId ? table.hand.find((card) => card.instanceId === table.raisedId) : null;
  if (lifted && isUsefulPlay(lifted, table)) return { id: 'again', target: onHand(lifted), words: facts(lifted) };

  if (table.health <= COACH_LAST_CALL) {
    const cure = worthPlaying(table).find((card) => card.type === 'special' && HEALS.includes(card.effect));
    if (cure) return { id: 'lastHeal', target: onHand(cure), words: facts(cure) };
    // A bear in stealth is not in anybody's way, so it is no wall.
    const wall = biggest(worthPlaying(table).filter((card) => isBear(card) && card.ability !== 'stealth'), table.field);
    if (wall && !table.field.some((card) => isBear(card) && !card.stealthActive)) {
      return { id: 'lastWall', target: onHand(wall), words: facts(wall) };
    }
  }

  if (play && isBear(play)) return { id: 'play', target: onHand(play), words: facts(play) };
  if (canRally(table)) return { id: 'rally', target: onButton('rally'), words: {} };
  if (play) return { id: playId(play), target: onHand(play), words: facts(play) };
  if (table.press) {
    return { id: 'move', target: onTable(table.press), words: { n: coachName(table.press), m: table.press.move } };
  }
  if (chuckLow) return swingAtHim();
  if (attacker) return { id: 'pick', target: onTable(attacker), words: { n: coachName(attacker) } };
  return closingStep(table);
};

/**
 * What the coach says about this table, or null for "nothing new": the gap
 * while a card is being dealt, when the line before stays up.
 *
 *   mulligan, picked          the opening hand is on offer; how many are marked
 *   playerTurn, ready         whose turn; the player may act (the draw is in)
 *   turn, hand, field, foes, energy, health, maxHealth, foeHealth,
 *   momentum, deckSize, bonus (the house rule's extra damage)
 *   moves, press              how many bears have a move to press, and the one
 *                             worth pressing: { instanceId, name, move, cost }
 *   heldId                    the bear picked up, to swing or to press
 *   attacker                  the bear picked to swing, while a target is wanted
 *   raisedId                  the hand card a finger has lifted
 *
 * The answer: `{ id, target, about?, words, beat }`. `target` is the thing the
 * line means: `{ kind: 'hand' | 'field', id }`, `{ kind: 'face' }` or
 * `{ kind: 'button', id }` (keep, swap, cancel, move, rally, end). `about` is a
 * second thing it mentions. `beat` turns the asides over.
 */
export const coachStep = (table) => {
  const decide = () => {
    if (table.mulligan) return openingStep(table);
    if (!table.playerTurn) return { id: 'chuck', target: null, words: {} };
    if (!table.ready) return null;
    if (table.press && table.press.instanceId === table.heldId && !finisher(table)) return pressStep(table);
    return table.attacker ? targetingStep(table) : mainStep(table);
  };
  const step = decide();
  if (!step) return null;
  const moving = table.mulligan || !table.playerTurn ? 0 : table.hand.length + table.field.length;
  return { ...step, beat: (table.turn || 0) + moving };
};

/* ------------------------------------------------------------- device key */

// Who still gets a coach. One record per device, beside the save and never in
// it: a phone that has been through both fights has had the lesson, whoever is
// signed in. `off` is the dismissal. `next` is a player asking for it (How to
// play's "Skip the lecture" and "Replay the lesson"), and it outranks both.
export const COACH_KEY = 'terrible-teddies-coach';
export const COACH_FIGHTS = 2;

const FRESH = Object.freeze({ fights: 0, off: false, next: false });

export const readCoach = (storage = browserLocalStorage()) => {
  try {
    const raw = JSON.parse(storage.getItem(COACH_KEY) || 'null');
    if (!raw || typeof raw !== 'object' || raw.v !== 1) return { ...FRESH };
    const fights = Math.floor(Number(raw.fights));
    return {
      fights: Number.isFinite(fights) ? Math.min(COACH_FIGHTS, Math.max(0, fights)) : 0,
      off: raw.off === true,
      next: raw.next === true,
    };
  } catch {
    return { ...FRESH };
  }
};

const writeCoach = (record, storage = browserLocalStorage()) => {
  storage.setItem(COACH_KEY, JSON.stringify({ v: 1, ...record }));
};

/** A player asked for the coach: on for their next fight, whatever came before. */
export const askForCoach = (storage) => writeCoach({ ...readCoach(storage), next: true }, storage);

/** The one press. For good, until they ask for it themselves. */
export const sendCoachAway = (storage) => writeCoach({ ...readCoach(storage), off: true, next: false }, storage);

/** A coached fight got past its opening hand. Two of these and it is over. */
export const noteCoachedFight = (storage) => {
  const now = readCoach(storage);
  writeCoach({ ...now, fights: Math.min(COACH_FIGHTS, now.fights + 1), next: false }, storage);
};

/**
 * Does this deal come with a coach?
 *
 * `save` is the store's `{ totalBattles, firstFightSeen, coachNextFight }`. A
 * save with two fights on it is not a new player's, on any device. One whose
 * first lesson was had somewhere else (`firstFightSeen` and no coached fight
 * here) is not sat through it again. `ghost` is a ladder fight: rated, and
 * against somebody's deck, so it is nobody's lesson.
 */
export const coachDue = ({ save = {}, ghost = false } = {}, storage) => {
  if (ghost) return false;
  const { fights, off, next } = readCoach(storage);
  if (next || save.coachNextFight === true) return true;
  if (off || fights >= COACH_FIGHTS) return false;
  if ((Number(save.totalBattles) || 0) >= COACH_FIGHTS) return false;
  return !(save.firstFightSeen === true && fights === 0);
};
