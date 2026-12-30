// What a swing will do, before it does it. The board prints the short tail
// on the "Pick a victim" prompt and keeps the full sentence for the same
// element, so a phone with no hover still sees the outcome.
//
// A swing can also set off the bears' own moves. Nothing in a move is left to
// chance, so they are walked here by the hook the engines call, and said in the
// line the log is about to print. That takes the whole table, so `ctx` is the
// swinger's side in the shape a Pub Brawl view has it, with the other side in it:
//   { health, maxHealth, hand, deckCount, foe: { field, health, maxHealth, handCount, deckCount } }
// Without `foe` the preview is of the swing alone and says nothing of moves,
// rather than half of it.

import {
  canSwingFace, describeBlockedTarget, effectiveAttack, gainedFuryStack, getValidTargets, resolveCreatureHit, stampSwing,
} from '@/utils/battleUtils';
import { onFace, onSwing } from '@/lib/moves';
import { moveOn } from '@/lib/moveStats';
import { moveLine } from '@/lib/moveWords';

const same = (card) => (other) => other.instanceId === card.instanceId;

// One side as moves.js walks it. Of the cards held and left only the count
// matters. Chuck has no hand to speak of, and draws nothing.
const sideOf = (field, { health, maxHealth = health, hand, handCount = hand?.length, deckCount }) => ({
  field,
  hp: health,
  maxHp: maxHealth,
  ...(Number.isInteger(handCount) && Number.isInteger(deckCount)
    ? { hand: Array(handCount).fill(null), deck: Array(deckCount).fill(null) }
    : {}),
});

/** The moves a swing sets off: `walk` is the hook, given the table as the hit leaves it. */
const setOff = (attacker, attackerField, ctx, lost, foeField, walk) => {
  const foe = ctx?.foe;
  if (!foe || !Number.isFinite(ctx.health) || !Number.isFinite(foe.health)) return null;
  const swung = (attackerField || []).map((card) => (same(attacker)(card) ? stampSwing(card) : card));
  return walk({
    me: sideOf(swung, ctx),
    foe: sideOf(foeField, { ...foe, health: Math.max(0, foe.health - lost) }),
  });
};

// What a bear's move does for itself on every swing is on its own card, and is
// the same whoever it is aimed at. A target's name leaves it out.
const forItself = (one) => one.mine && moveOn(one).on === 'swing' && one.did.every((row) => (
  row.to ? row.to.every((bear) => bear.id === one.id) : row.op === 'heal' || row.op === 'draw'
));

const moveLines = (hit) => (hit.moves || []).filter((one) => !forItself(one)).map(moveLine);

/**
 * `kills`, `hpLeft` and the rest are the swing by itself. What the moves add
 * comes after it: `moves` in the order they go off, `back` what the swinger
 * takes for it, `lost` when that puts it down, and `gone` when the target is off
 * the table by the end of it, whichever of the two did it.
 */
export const previewStrike = (attacker, target, attackerField, ctx, bonus = 0) => {
  const { survivor, overkill, dmg } = resolveCreatureHit(attacker, target, attackerField, bonus, ctx);
  const raw = attackerField ? effectiveAttack(attacker, attackerField, ctx) : attacker.attack;
  const shielded = target?.ability === 'shield' && attacker?.ability !== 'piercing' && attacker?.ability !== 'strip';
  const others = ctx?.foe?.field || [];
  const after = setOff(
    attacker, attackerField, ctx, overkill,
    survivor ? others.map((card) => (same(target)(card) ? survivor : card)) : others.filter((card) => !same(target)(card)),
    (table) => onSwing(table, attacker, target),
  );
  const moves = after?.fired ?? [];
  const downed = (card) => moves.some((one) => one.down.some((bear) => bear.id === card.instanceId));
  return {
    dmg,
    kills: survivor == null,
    overkill,
    hpLeft: survivor ? survivor.currentHp : 0,
    halved: Boolean(shielded && raw > 0),
    fury: gainedFuryStack(target, survivor),
    moves,
    back: moves.flatMap((one) => one.did)
      .flatMap((row) => (row.op === 'dmg' ? row.to : []))
      .reduce((sum, bear) => sum + (bear.id === attacker.instanceId ? bear.n : 0), 0),
    lost: downed(attacker),
    gone: survivor == null || downed(target),
  };
};

export const previewFace = (attacker, attackerField, ctx, bonus = 0) => {
  if (!canSwingFace(attacker)) return { blocked: 'creatures', dmg: 0 };
  const dmg = effectiveAttack(attacker, attackerField, ctx) + (bonus || 0);
  const after = setOff(attacker, attackerField, ctx, dmg, ctx?.foe?.field || [], (table) => onFace(table, attacker));
  return { blocked: null, dmg, moves: after?.fired ?? [] };
};

export const MAX_NAME_IN_TAIL = 12;
const lastName = (card) => {
  const bit = String(card?.name || 'them').split(' ').pop();
  return bit.length <= MAX_NAME_IN_TAIL ? bit : `${bit.slice(0, MAX_NAME_IN_TAIL - 1)}…`;
};

// The prompt is one line that is cut off where it runs out, so none of these is
// longer than "10 dmg, ruins" with the name after it.
const strikeTail = (hit, who) => {
  if (hit.lost) return `${hit.dmg} dmg, ruins ${hit.gone ? 'both' : 'yours'}`;
  if (hit.back) return hit.gone ? `ruins ${who}, ${hit.back} back` : `${hit.dmg} to ${who}, ${hit.back} back`;
  return hit.gone ? `${hit.dmg} dmg, ruins ${who}` : `${hit.dmg} dmg, ${who} stays`;
};

/**
 * `tail` is the clause after "Pick a victim for Name". `full` is the same
 * fact in a sentence, for the prompt's accessible name. `ctx` is previewStrike's;
 * a caller that knows only the swinger's health may give that alone.
 */
export const strikePrompt = ({
  attacker,
  attackerField = [],
  defenderField = [],
  focusId = null,
  foeName = 'Chuck',
  health = null,
  ctx = Number.isFinite(health) ? { health } : undefined,
  bonus = 0,
} = {}) => {
  if (!attacker) return { tail: '', full: '' };
  const targets = getValidTargets(attackerField, defenderField);
  const focused = focusId && focusId !== 'face'
    ? targets.find((t) => t.instanceId === focusId)
    : null;
  const subject = focused || (focusId === 'face' ? null : targets[0]);

  if (subject) {
    const hit = previewStrike(attacker, subject, attackerField, ctx, bonus);
    if (attacker.ability === 'blackout') {
      return {
        tail: `${hit.dmg} dmg, they pick`,
        full: `${attacker.name} picks a bear. You do not. About ${hit.dmg} if it lands clean.`,
      };
    }
    const tail = strikeTail(hit, lastName(subject));
    const bits = [`${attacker.name} puts ${hit.dmg} on ${subject.name}.`];
    if (hit.kills) bits.push(hit.overkill ? `Ruins them. ${hit.overkill} keeps going, onto ${foeName}.` : 'Ruins them.');
    else bits.push(`${hit.hpLeft} HP left.`);
    if (hit.halved) bits.push('Rubber takes the edge off.');
    if (hit.fury) bits.push('That one woke the whiskey.');
    bits.push(...moveLines(hit));
    return { tail, full: bits.join(' ') };
  }

  const face = previewFace(attacker, attackerField, ctx, bonus);
  if (face.blocked) {
    return {
      tail: 'creatures only',
      full: `${attacker.name} can take the other bears this turn. ${foeName} waits.`,
    };
  }
  const trap = defenderField.find((c) => c.type === 'trap');
  if (trap) {
    const n = trap.amount || 3;
    return {
      tail: `trap bites, ${n} back`,
      full: `${trap.name} is waiting to bite back for ${n}.`,
    };
  }
  return {
    tail: `${face.dmg} on ${foeName}`,
    full: [`${attacker.name} goes for ${foeName}'s mouth, for ${face.dmg}.`, ...moveLines(face)].join(' '),
  };
};

/**
 * Name for a card the swing cannot reach. The bare `Attack ${name}` is what a
 * legal target says when the preview failed to compute, so a hidden bear
 * (Heels-in-Hand Holly, while stealth holds) must not wear it: that label,
 * with no −N / Kills / 0, is how a blocked card was read as a broken aim.
 */
export const blockedAttackLabel = (card, defenderField) => {
  const blocked = describeBlockedTarget(card, defenderField);
  if (!blocked) return `Attack ${card?.name || 'them'}`;
  return `${blocked.title}. ${blocked.description}`;
};

/** The short mark painted on a legal target while an attacker is chosen. */
export const strikeBadge = (hit) => {
  if (!hit) return '';
  if (hit.gone) return 'Kills';
  // A shield can take a 1-attack swing to nothing. "−0" reads as a broken counter.
  if (!hit.dmg) return '0';
  return `−${hit.dmg}`;
};

/**
 * The accessible name of a target. The card's own words stay the description,
 * so this is only the swing. A Blackout does not name a bear: it picks.
 */
export const attackLabel = (name, hit, attacker) => {
  if (attacker?.ability === 'blackout') {
    const n = hit?.dmg ?? attacker.attack ?? 0;
    return `Attack a bear. ${attacker.name} picks. About ${n} if it lands clean.`;
  }
  if (!hit) return `Attack ${name}`;
  let line = `Attack ${name} for ${hit.dmg}.`;
  if (hit.kills) line += hit.overkill ? ` Ruins them, and ${hit.overkill} keeps going.` : ' Ruins them.';
  else {
    line += ` ${hit.hpLeft} HP left.`;
    if (hit.halved) line += ' Rubber takes the edge off.';
    if (hit.fury) line += ' That wakes the whiskey.';
  }
  return [line, ...moveLines(hit)].join(' ');
};

/** What the face button's description says. The name itself stays put. */
export const faceAside = ({
  foeName = 'Chuck', attacker, attackerField = [], defenderField = [], health,
  ctx = Number.isFinite(health) ? { health } : undefined, bonus = 0,
} = {}) => {
  const face = previewFace(attacker, attackerField, ctx, bonus);
  // A Quickie cannot reach the mouth yet, so a trap on that side does not spring.
  if (face.blocked) return `${foeName} waits. Creatures only this turn.`;
  const trap = (defenderField || []).find((c) => c.type === 'trap');
  if (trap) return `${trap.name} bites back for ${trap.amount || 3}.`;
  return [`${face.dmg} on ${foeName}.`, ...moveLines(face)].join(' ');
};
