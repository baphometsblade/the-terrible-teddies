// Two-seat policy for the balance harness. It reads only what a player at
// the table can see, and it sends only intents the combat engine already
// accepts. Hard is the measuring stick: it spends the turn, takes a kill,
// goes face when the swing ends the fight, and presses a move that helps.

import { canAttack, canSwingFace, effectiveAttack, effectiveCost, getValidTargets } from '../utils/battleUtils.js';
import { cardWouldDoSomething } from '../components/GameBoard/turn.js';
import { bestPress } from './moves.js';
import { legalIntents } from './combat/engine.js';
import { orderAttackers, planAttackTarget } from '../utils/opponentMind.js';

const OTHER = { a: 'b', b: 'a' };

const tableOf = (state, seat) => {
  const me = state.seats[seat];
  const foe = state.seats[OTHER[seat]];
  return {
    me: {
      field: me.field, hp: me.health, maxHp: me.maxHealth, energy: me.energy,
      hand: me.hand, deck: me.deck, cut: me.cut || 0,
    },
    foe: {
      field: foe.field, hp: foe.health, maxHp: foe.maxHealth, energy: foe.energy,
      hand: foe.hand, deck: foe.deck, cut: foe.cut || 0,
    },
  };
};

const wouldLand = (card, side) => cardWouldDoSomething(card, {
  field: side.field,
  health: side.health,
  maxHealth: side.maxHealth,
  deckSize: side.deck.length,
});

const scorePlay = (card, me, foe) => {
  const cost = effectiveCost(card, me.field) ?? 0;
  let score = (card.attack || 0) + (card.defense || 0) - cost;
  const enemies = foe.field.filter((c) => c.type === 'action' && !c.stealthActive);
  if (card.type === 'action') {
    if (card.ability === 'taunt') score += enemies.length ? 5 : 1;
    if (card.ability === 'protect') score += enemies.length ? 4 : 1;
    if (card.ability === 'shield') score += 2;
    if (card.ability === 'royal') score += me.field.some((c) => c.type === 'action') ? 4 : 1;
    if (card.ability === 'rush') score += enemies.length ? 4 : 0;
    if (card.ability === 'stealth') score += 1;
  }
  if (card.type === 'trap') {
    const threatened = enemies.reduce((n, c) => n + (c.attack || 0), 0);
    score += me.health <= 12 ? 6 : (threatened >= me.health ? 5 : 2);
    score += (card.amount || 0) * 0.4;
  }
  if (card.type === 'special') {
    if (card.effect === 'heal') score += me.health <= 16 ? 8 : (me.health < me.maxHealth ? 1 : -8);
    if (card.effect === 'draw') score += me.hand.length <= 4 && me.deck.length > 1 ? 6 : (me.deck.length > 1 ? 2 : -6);
    if (card.effect === 'buff') score += me.field.some((c) => c.type === 'action') ? 5 : -8;
    if (card.effect === 'topUp') score += me.health < me.maxHealth ? 4 : 0;
    if (card.effect === 'lastOrders') score += me.health <= 8 ? 7 : 2;
    if (card.effect === 'cutOff') score += enemies.length ? 4 : 1;
    if (card.effect === 'onTab') score += me.hand.length <= 4 ? 3 : 0;
  }
  return score;
};

const lethalFace = (me, foe) => {
  if (getValidTargets(me.field, foe.field).length > 0) return false;
  const ready = me.field.filter((card) => canAttack(card) && canSwingFace(card));
  const dmg = ready.reduce((n, card) => n + effectiveAttack(card, me.field, { health: me.health }), 0);
  return dmg >= foe.health;
};

/**
 * One intent for `seat`. `mind` is easy, normal or hard.
 * Easy plays the cheapest useful card and hits the smallest threat.
 * Normal spends the turn in hand order and takes a kill when it can.
 * Hard scores the hand, holds a fury it cannot finish, and goes face on lethal.
 */
export function chooseBalanceIntent(state, seat, mind = 'hard') {
  const legal = legalIntents(state, seat);
  if (legal.mulligan) {
    const toss = mind === 'easy'
      ? []
      : state.seats[seat].hand
        .filter((card) => card.effect === 'heal' || (card.cost ?? 0) >= 5)
        .map((card) => card.instanceId);
    return { type: 'mulligan', toss };
  }
  if (!legal.end) return { type: 'end' };

  const me = state.seats[seat];
  const foe = state.seats[OTHER[seat]];

  if (legal.rally && mind !== 'easy') return { type: 'rally' };

  const playable = legal.play
    .map((id) => me.hand.find((card) => card.instanceId === id))
    .filter((card) => card && wouldLand(card, me));

  if (playable.length) {
    let pick = playable[0];
    if (mind === 'easy') {
      pick = playable.reduce((best, card) => (
        (effectiveCost(card, me.field) ?? 0) < (effectiveCost(best, me.field) ?? 0) ? card : best
      ));
    } else if (mind === 'hard') {
      pick = playable.reduce((best, card) => (
        scorePlay(card, me, foe) > scorePlay(best, me, foe) ? card : best
      ));
      if (scorePlay(pick, me, foe) < 0 && playable.length === 1) pick = null;
    }
    if (pick) return { type: 'play', instanceId: pick.instanceId };
  }

  if (legal.moves.length && mind !== 'easy') {
    if (mind === 'hard') {
      const press = bestPress(tableOf(state, seat));
      if (press) return { type: 'move', instanceId: press.fired[0].id };
    } else {
      return { type: 'move', instanceId: legal.moves[0] };
    }
  }

  if (legal.attackers.length) {
    if (mind === 'hard' && lethalFace(me, foe)) {
      const face = legal.attackers.find((row) => row.targets.includes('face'));
      if (face) return { type: 'attack', attackerId: face.id, targetId: 'face' };
    }
    const attackers = legal.attackers
      .map((row) => me.field.find((card) => card.instanceId === row.id))
      .filter(Boolean);
    const ordered = mind === 'hard'
      ? orderAttackers({
        difficulty: 'hard',
        attackers,
        attackerField: me.field,
        enemyField: foe.field,
        health: me.health,
      })
      : attackers;
    const attacker = ordered[0];
    const slot = legal.attackers.find((row) => row.id === attacker.instanceId) || legal.attackers[0];
    const targets = getValidTargets(me.field, foe.field);
    if (targets.length === 0) {
      return slot.targets.includes('face')
        ? { type: 'attack', attackerId: slot.id, targetId: 'face' }
        : { type: 'end' };
    }
    if (mind === 'easy') {
      const worst = targets.reduce((best, t) => ((t.attack || 0) < (best.attack || 0) ? t : best));
      return { type: 'attack', attackerId: slot.id, targetId: worst.instanceId };
    }
    const target = planAttackTarget({
      difficulty: mind === 'hard' ? 'hard' : 'normal',
      attacker,
      targets,
      attackerField: me.field,
      company: ordered.slice(1),
      health: me.health,
    });
    if (!target) return { type: 'end' };
    return { type: 'attack', attackerId: attacker.instanceId, targetId: target.instanceId };
  }

  return { type: 'end' };
}
