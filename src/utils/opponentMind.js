// How Chuck spends a turn, by the difficulty the fight was dealt at.
// Easy and Normal and Hard already differed in energy and in the crew.
// This is the part where they differ in judgement.
//
// The balance sim does not call this. It keeps both sides on the neutral
// greedy player (chooseOpponentPlays / chooseAttackTarget) so a card's win
// rate is about the card, not about which stool Chuck is on.

import { damageToCreatureHp, effectiveAttack, effectiveCost, getValidTargets } from './battleUtils.js';
import { chooseAttackTarget, chooseOpponentPlays } from './opponentAI.js';
import { OPPONENT_NAME } from './teddyTalk.js';
import { cardWouldDoSomething } from '../components/GameBoard/turn.js';

export const MIND_LINES = {
  easy: `${OPPONENT_NAME} is swinging wild. Aim was never his strong suit.`,
  normal: `${OPPONENT_NAME} is playing the top card. He does that with people, too.`,
  hard: `${OPPONENT_NAME} is reading the table. And the neckline. Mostly the neckline.`,
};

export const mindLine = (difficulty) => MIND_LINES[difficulty] || MIND_LINES.normal;

/** Hard refuses a swing that would only wake a fury it cannot finish. */
export const holdLine = (name) => `${name} holds. Hitting that one only makes it meaner.`;

const costOf = (card, field) => effectiveCost(card, field) ?? 0;

const hpOf = (card) => card.currentHp ?? card.defense ?? 0;

const hitCtx = (health) => (Number.isFinite(health) ? { health } : undefined);

// The same "would this change anything" rule the End Turn button uses.
// A heal into a full bar and a buff into an empty table are legal and useless.
// One difference: the player's draw lands whenever the deck has a card, and
// Chuck's never does. He holds no hand (the board deals nothing to a handless
// side and spends the card, playPlainSpecial), so a draw, and On the Tab with
// it, is a play that changes nothing for him whatever his deck holds.
const wouldLand = (card, { field, deck, ownHp, maxHp }) => {
  if (card.type === 'special' && (card.effect === 'draw' || card.effect === 'onTab')) return false;
  return cardWouldDoSomething(card, {
    field,
    health: ownHp,
    maxHealth: maxHp ?? 30,
    deckSize: Math.max(0, (deck?.length || 1) - 1),
  });
};

const scoreCard = (card, field, enemyField, ownHp, already, sharp = false) => {
  const board = [...field, ...already];
  const cost = costOf(card, board);
  let score = (card.attack || 0) + (card.defense || 0) - cost;
  const enemies = enemyField.filter((c) => c.type === 'action' && !c.stealthActive);
  if (card.ability === 'taunt') score += enemies.length ? 5 : 1;
  if (card.ability === 'protect') score += enemies.length ? 4 : 1;
  if (card.ability === 'shield') score += 2;
  if (card.ability === 'royal') score += board.some((c) => c.type === 'action') ? 4 : 1;
  if (card.ability === 'swarm') score += board.some((c) => c.type === 'action') ? 2 : 0;
  if (card.ability === 'fury') score += 1;
  if (card.ability === 'rush') {
    const kills = enemies.some((c) => damageToCreatureHp(card, c, board) >= (c.currentHp ?? c.defense ?? 0));
    score += kills ? 7 : (enemies.length ? 3 : -1);
  }
  if (card.type === 'special' && card.effect === 'heal') score += ownHp < 20 ? 6 : -6;
  if (card.type === 'special' && card.effect === 'buff') score += board.some((c) => c.type === 'action') ? 5 : -8;
  if (card.type === 'special' && card.effect === 'topUp') score += ownHp < 25 ? 5 : 1;
  if (card.type === 'special' && card.effect === 'lastOrders') score += ownHp <= 5 ? 8 : 2;
  if (card.type === 'special' && card.effect === 'cutOff') score += 4;
  if (card.ability === 'pour') score += 2;
  if (card.ability === 'orders') score += ownHp <= 5 ? 5 : 1;
  if (card.ability === 'cutoff') score += 2;
  if (card.ability === 'tab') score += 2;
  if (card.type === 'trap') {
    score += card.interest ? 3 : 2;
    if (sharp) {
      const threat = enemies.reduce((n, c) => n + (c.attack || 0), 0);
      if (ownHp <= 12 || threat >= ownHp) score += 3;
    }
  }
  return score;
};

const planHard = ({ deck, field, energy, maxField, enemyField, ownHp, maxHp, engine }) => {
  const sharp = liveMind(engine);
  const plays = [];
  const left = [...deck];
  let energyLeft = energy;
  while (plays.length + field.length < maxField && energyLeft > 0) {
    let best = -1;
    let bestScore = -Infinity;
    const bodiesFirst = sharp
      && !plays.some((card) => card.type === 'action')
      && !field.some((card) => card.type === 'action');
    for (let i = 0; i < left.length; i += 1) {
      const cost = costOf(left[i], [...field, ...plays]);
      if (cost > energyLeft) continue;
      // A bar special settles before this turn's bodies land, so what it can
      // do is judged against the table as it stands, never against creatures
      // the plan has only just chosen. Without this a heal into a bar that
      // cannot fill (a ghost deck's face is not always 30) and a buff into an
      // empty table were planned around, and spent a turn's energy on nothing.
      if (left[i].type === 'special' && !wouldLand(left[i], { field, deck: left, ownHp, maxHp })) continue;
      // A buff wants a body already down. Hold it until a creature is chosen
      // or already standing, so the pump is not spent on an empty table.
      if (bodiesFirst && left[i].type === 'special' && left[i].effect === 'buff') continue;
      const score = scoreCard(left[i], field, enemyField, ownHp, plays, sharp);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best < 0 || bestScore < 0) break;
    const [card] = left.splice(best, 1);
    energyLeft -= costOf(card, [...field, ...plays]);
    plays.push(card);
  }
  if (plays.length === 0) {
    const worth = deck.filter((card) => wouldLand(card, { field, deck, ownHp, maxHp }));
    if (worth.length === 0) return { plays: [], remainingDeck: deck, energyLeft: energy };
    const greedy = chooseOpponentPlays(worth, field.length, energy, maxField, field);
    const played = new Set(greedy.plays);
    return {
      plays: greedy.plays,
      remainingDeck: deck.filter((card) => !played.has(card)),
      energyLeft: greedy.energyLeft,
    };
  }
  const played = new Set(plays);
  return { plays, remainingDeck: deck.filter((c) => !played.has(c)), energyLeft };
};

const planEasy = ({ deck, field, energy, maxField, ownHp = 30, maxHp = 30 }) => {
  // Affordable on its own, against the turn's energy. A dearer heal dealt
  // first must not spend the budget and hide a cheaper body behind it.
  const candidates = deck.filter((card) => (
    chooseOpponentPlays([card], field.length, energy, maxField, field).plays.length === 1
  ));
  if (candidates.length === 0) return { plays: [], remainingDeck: deck, energyLeft: energy };
  const live = candidates.filter((card) => wouldLand(card, { field, deck, ownHp, maxHp }));
  const pool = live.length ? live : candidates;
  const play = pool.reduce((best, card) => (
    costOf(card, field) < costOf(best, field) ? card : best
  ));
  return {
    plays: [play],
    remainingDeck: deck.filter((c) => c !== play),
    energyLeft: energy - costOf(play, field),
  };
};

// Engine 5 reads the table. Engines 1-4 keep the mind they were dealt with,
// so a ticket in flight still walks to the same hash. A missing version is
// the live mind: the board's own fight and the unit tests play that.
const liveMind = (engine) => engine == null || Number(engine) >= 5;

const planNormal = (args) => {
  // A step up from deck order: spend the turn, but still take the first
  // affordable body when two cards score the same, so Normal stays readable.
  const hard = planHard(args);
  if (hard.plays.length) return hard;
  return chooseOpponentPlays(args.deck, args.field.length, args.energy, args.maxField, args.field);
};

/**
 * Which cards Chuck plays this turn.
 * Easy plays a single cheap card. Normal is the old deck-order greedy pass
 * on engines 1-4, and a scored spend from engine 5. Hard spends the energy
 * on the cards that answer the table.
 */
export const planOpponentPlays = ({
  difficulty = 'normal',
  deck,
  field = [],
  energy,
  maxField = 3,
  enemyField = [],
  ownHp = 30,
  maxHp = 30,
  engine,
} = {}) => {
  const args = { deck, field, energy, maxField, enemyField, ownHp, maxHp, engine };
  if (difficulty === 'hard') return planHard(args);
  if (difficulty === 'easy') return planEasy(args);
  if (liveMind(engine)) return planNormal(args);
  return chooseOpponentPlays(deck, field.length, energy, maxField, field);
};

const worstTarget = (targets) => targets.reduce((best, t) => {
  const atk = t.attack ?? 0;
  const hp = t.currentHp ?? t.defense ?? 0;
  const bestAtk = best.attack ?? 0;
  const bestHp = best.currentHp ?? best.defense ?? 0;
  if (atk !== bestAtk) return atk < bestAtk ? t : best;
  return hp > bestHp ? t : best;
});

const preferThreat = (pool) => pool.reduce((best, t) => {
  const atk = t.attack ?? 0;
  const bestAtk = best.attack ?? 0;
  if (atk !== bestAtk) return atk > bestAtk ? t : best;
  return hpOf(t) < hpOf(best) ? t : best;
});

const growsFury = (card) => card.ability === 'fury' && (card.furyStacks ?? 0) < 3;

/**
 * Hard's target, once the easy and normal stools have been ruled out.
 * A kill now beats a chip. A fury the whole wave can finish is worth the
 * chip that sets it up. A fury that would survive the wave is left alone
 * when anything else is legal, and held entirely when it is the only bear.
 */
const hardTarget = ({ attacker, targets, attackerField, company = [], health, bonus = 0 }) => {
  const ctx = hitCtx(health);
  const dmg = (a, t) => damageToCreatureHp(a, t, attackerField, bonus, ctx);
  const personal = targets.filter((t) => dmg(attacker, t) >= hpOf(t));
  if (personal.length) return preferThreat(personal);

  const crew = [attacker, ...company.filter((c) => c && c.ability !== 'blackout' && c.instanceId !== attacker.instanceId)];
  const finishable = targets.filter((t) => crew.reduce((n, a) => n + dmg(a, t), 0) >= hpOf(t));
  if (finishable.length) return preferThreat(finishable);

  const safe = targets.filter((t) => !growsFury(t));
  if (safe.length) return preferThreat(safe);
  return null;
};

/**
 * Who this attacker hits. Easy picks the smallest threat. Normal takes the
 * kill the neutral chooser already prefers. Hard will not feed a fury the
 * wave cannot finish: it returns null, and the board holds the swing.
 * `company` is the attackers still to swing after this one.
 */
export const planAttackTarget = ({
  difficulty = 'normal',
  attacker,
  targets,
  attackerField,
  company = [],
  health,
  bonus = 0,
} = {}) => {
  if (!targets || targets.length === 0) return null;
  if (difficulty === 'easy' && targets.length > 1) return worstTarget(targets);
  if (difficulty !== 'hard') return chooseAttackTarget(targets, attacker, attackerField);
  return hardTarget({ attacker, targets, attackerField, company, health, bonus });
};

const bestKill = (attacker, targets, attackerField, health, bonus = 0) => {
  const ctx = hitCtx(health);
  let best = null;
  for (const t of targets) {
    if (damageToCreatureHp(attacker, t, attackerField, bonus, ctx) < hpOf(t)) continue;
    const threat = t.attack ?? 0;
    const hp = hpOf(t);
    if (!best || threat > best.threat || (threat === best.threat && hp < best.hp)) {
      best = { threat, hp };
    }
  }
  return best;
};

/**
 * Hard sends the smallest bear that can kill the scariest legal target,
 * so the big swing is still around once the Catcall is on the floor.
 * Bears that cannot kill anything follow, hardest hit first. A Blackout
 * goes last: it does not aim, and it must not spend the kill the others
 * were lining up. Easy and Normal keep the order the field already has.
 */
export const orderAttackers = ({
  difficulty = 'normal',
  attackers = [],
  attackerField = [],
  enemyField = [],
  health,
  bonus = 0,
} = {}) => {
  if (difficulty !== 'hard' || attackers.length < 2) return attackers;
  const targets = getValidTargets(null, enemyField);
  const ctx = hitCtx(health);
  return attackers.map((card, index) => ({ card, index })).sort((a, b) => {
    if (a.card.ability === 'blackout' || b.card.ability === 'blackout') {
      if (a.card.ability === b.card.ability) return a.index - b.index;
      return a.card.ability === 'blackout' ? 1 : -1;
    }
    const ka = bestKill(a.card, targets, attackerField, health, bonus);
    const kb = bestKill(b.card, targets, attackerField, health, bonus);
    if (!!ka !== !!kb) return ka ? -1 : 1;
    if (ka && kb && ka.threat !== kb.threat) return kb.threat - ka.threat;
    const swing = effectiveAttack(a.card, attackerField, ctx) - effectiveAttack(b.card, attackerField, ctx);
    if (swing) return ka ? swing : -swing;
    return a.index - b.index;
  }).map(({ card }) => card);
};
