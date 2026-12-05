// What a swing will do, before it does it. The board prints the short tail
// on the "Pick a victim" prompt and keeps the full sentence for the same
// element, so a phone with no hover still sees the outcome.

import {
  canSwingFace, describeBlockedTarget, effectiveAttack, gainedFuryStack, getValidTargets, resolveCreatureHit,
} from '@/utils/battleUtils';

export const previewStrike = (attacker, target, attackerField, ctx, bonus = 0) => {
  const { survivor, overkill, dmg } = resolveCreatureHit(attacker, target, attackerField, bonus, ctx);
  const raw = attackerField ? effectiveAttack(attacker, attackerField, ctx) : attacker.attack;
  const shielded = target?.ability === 'shield' && attacker?.ability !== 'piercing' && attacker?.ability !== 'strip';
  return {
    dmg,
    kills: survivor == null,
    overkill,
    hpLeft: survivor ? survivor.currentHp : 0,
    halved: Boolean(shielded && raw > 0),
    fury: gainedFuryStack(target, survivor),
  };
};

export const previewFace = (attacker, attackerField, ctx, bonus = 0) => {
  if (!canSwingFace(attacker)) return { blocked: 'creatures', dmg: 0 };
  return { blocked: null, dmg: effectiveAttack(attacker, attackerField, ctx) + (bonus || 0) };
};

const lastName = (card) => {
  const bit = String(card?.name || 'them').split(' ').pop();
  return bit.length <= 12 ? bit : `${bit.slice(0, 11)}…`;
};

/**
 * `tail` is the clause after "Pick a victim for Name". `full` is the same
 * fact in a sentence, for the prompt's accessible name.
 */
export const strikePrompt = ({
  attacker,
  attackerField = [],
  defenderField = [],
  focusId = null,
  foeName = 'Chuck',
  health = null,
  bonus = 0,
} = {}) => {
  const ctx = Number.isFinite(health) ? { health } : undefined;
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
    const who = lastName(subject);
    const tail = hit.kills ? `${hit.dmg} dmg, ruins ${who}` : `${hit.dmg} dmg, ${who} stays`;
    const bits = [`${attacker.name} puts ${hit.dmg} on ${subject.name}.`];
    if (hit.kills) bits.push(hit.overkill ? `Ruins them. ${hit.overkill} keeps going, onto ${foeName}.` : 'Ruins them.');
    else bits.push(`${hit.hpLeft} HP left.`);
    if (hit.halved) bits.push('Rubber takes the edge off.');
    if (hit.fury) bits.push('That one woke the whiskey.');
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
    full: `${attacker.name} goes for ${foeName}'s mouth, for ${face.dmg}.`,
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
  if (hit.kills) return 'Kills';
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
  if (hit.kills) {
    return hit.overkill
      ? `Attack ${name} for ${hit.dmg}. Ruins them, and ${hit.overkill} keeps going.`
      : `Attack ${name} for ${hit.dmg}. Ruins them.`;
  }
  let line = `Attack ${name} for ${hit.dmg}. ${hit.hpLeft} HP left.`;
  if (hit.halved) line += ' Rubber takes the edge off.';
  if (hit.fury) line += ' That wakes the whiskey.';
  return line;
};

/** What the face button's description says. The name itself stays put. */
export const faceAside = ({
  foeName = 'Chuck', attacker, attackerField = [], defenderField = [], health, bonus = 0,
} = {}) => {
  const ctx = Number.isFinite(health) ? { health } : undefined;
  const face = previewFace(attacker, attackerField, ctx, bonus);
  // A Quickie cannot reach the mouth yet, so a trap on that side does not spring.
  if (face.blocked) return `${foeName} waits. Creatures only this turn.`;
  const trap = (defenderField || []).find((c) => c.type === 'trap');
  if (trap) return `${trap.name} bites back for ${trap.amount || 3}.`;
  return `${face.dmg} on ${foeName}.`;
};
