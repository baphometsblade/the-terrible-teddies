// Headless AI-vs-AI. Both sides play with the same rules the board uses
// (energy, summoning sickness, taunt/protect/stealth, shield, fury, traps,
// heal and buff, and each bear's own move, at the moment houseBattle.js gives
// it). There is no hand: each side plays from its deck the way Chuck does, so
// a draw, a special's or a move's, does nothing here. That is enough to see
// which bodies win too often. Not the campaign. A measuring stick.

import { ALL_CARDS } from '@/stores/gameStore';
import {
  canAttack, canSwingFace, effectiveAttack, getValidTargets, pickBlackoutTarget, readyCreatures, resolveCreatureHit,
  stampSwing,
} from '@/utils/battleUtils';
import { resolveArrival } from '@/lib/arrivals';
import { chooseAttackTarget, chooseOpponentPlays } from '@/utils/opponentAI';
import { energyForTurn, MAX_FIELD_SIZE, openerFirst } from '@/components/GameBoard/turn';
import { applyInterest, commitBarSpecial, energyAfterCut, playPlainSpecial, tabTip } from '@/lib/barService';
import {
  onArrive, onDawn, onDusk, onFace, onSwing, pressMoves, stampMove,
} from '@/lib/moves';

export const SIM_MAX_TURNS = 30;
const START_HP = 30;

export const mulberry32 = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const shuffle = (cards, random) => {
  const out = [...cards];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

const stamp = (card, id) => ({
  ...card,
  instanceId: id,
  currentHp: card.defense ?? 0,
  summoningSick: true,
  hasAttacked: false,
  ...(card.ability === 'stealth' ? { stealthActive: true } : {}),
});

const makeSide = (cards, side, random) => {
  const { deck, opener } = openerFirst(
    shuffle(cards, random).map((card, i) => stampMove({ ...card, instanceId: `${side}-${i}` })),
  );
  return {
    hp: START_HP,
    maxHp: START_HP,
    fatigue: 0,
    cut: 0,
    deck: opener ? deck.slice(1) : deck,
    field: opener ? [stamp(opener, opener.instanceId)] : [],
  };
};

// On the Tab bills nothing here, as it bills Chuck nothing: no card is dealt to
// a side with no hand. So neither side ever has a tab to pay.
const applySpecial = (side, foe, card) => {
  const table = {
    health: side.hp,
    maxHealth: side.maxHp,
    field: side.field,
    deck: side.deck,
    hand: [],
    handRoom: 0,
  };
  const played = playPlainSpecial(table, card) || commitBarSpecial(table, card);
  if (!played) return;
  side.hp = played.health;
  side.field = played.field;
  side.deck = played.deck;
  // Cut off is the other side's next round.
  foe.cut += played.energyCut;
};

const over = (one, other) => one.hp <= 0 || other.hp <= 0;

// One of the moments in moves.js, with `actor` as the side whose moment it is.
// Says whether both sides are there to carry on.
const moment = (actor, defender, hook) => {
  if (over(actor, defender)) return false;
  const after = hook({ me: actor, foe: defender });
  Object.assign(actor, after.me);
  Object.assign(defender, after.foe);
  return !over(actor, defender);
};

const playCards = (actor, defender, plays, random) => {
  for (const card of plays) {
    if (card.type === 'special') {
      applySpecial(actor, defender, card);
    } else if (card.type !== 'action') {
      actor.field = [...actor.field, stamp(card, card.instanceId)];
    } else {
      const stamped = stamp(card, card.instanceId);
      const arrival = resolveArrival({
        card: stamped,
        ownField: [...actor.field, stamped],
        enemyField: defender.field,
        ownHp: actor.hp,
        enemyHp: defender.hp,
        random,
      });
      actor.field = arrival.ownField;
      defender.field = arrival.enemyField;
      actor.hp = arrival.ownHp;
      defender.hp = arrival.enemyHp;
      if (!moment(actor, defender, (table) => onArrive(table, card.instanceId))) return;
    }
  }
};

// Each bear is looked up again when its turn comes: a move between two swings
// can put it down, sit it out or give it another go.
const swing = (actor, defender, random) => {
  const standing = (id) => actor.field.find((c) => c.instanceId === id);
  const queue = actor.field.filter(canAttack).map((c) => c.instanceId);
  while (queue.length > 0 && !over(actor, defender)) {
    const id = queue.shift();
    const attacker = standing(id);
    if (!attacker || !canAttack(attacker)) continue;
    const spend = (attack = attacker.attack) => {
      actor.field = actor.field.map((c) => (c.instanceId === id ? stampSwing({ ...c, attack }) : c));
    };
    const targets = getValidTargets(actor.field, defender.field);
    if (targets.length === 0) {
      // Quickie can hit a creature the turn it arrives, and nothing else.
      if (!canSwingFace(attacker)) continue;
      const trap = defender.field.find((c) => c.type === 'trap');
      if (trap) {
        // The trap takes the swing: nothing reaches the face behind it.
        actor.hp -= trap.amount || 3;
        defender.field = defender.field.filter((c) => c.instanceId !== trap.instanceId);
        spend(applyInterest(attacker, trap).attack);
        continue;
      }
      defender.hp -= effectiveAttack(attacker, actor.field, { health: actor.hp });
      spend();
      moment(actor, defender, (table) => onFace(table, attacker));
      continue;
    }
    const target = attacker.ability === 'blackout'
      ? pickBlackoutTarget(targets, random)
      : chooseAttackTarget(targets, attacker, actor.field);
    const hit = resolveCreatureHit(attacker, target, actor.field, 0, { health: actor.hp });
    defender.hp -= hit.overkill;
    defender.field = defender.field.flatMap((c) => (
      c.instanceId === target.instanceId ? (hit.survivor ? [hit.survivor] : []) : [c]
    ));
    spend();
    moment(actor, defender, (table) => onSwing(table, attacker, target));
    const again = standing(id);
    if (again?.movedAgain && canAttack(again)) queue.unshift(id);
  }
};

const takeTurn = (actor, defender, turn, random) => {
  actor.field = actor.field.map((c) => ({ ...c, stealthActive: false }));
  if (actor.deck.length === 0) {
    actor.fatigue += 1;
    actor.hp -= actor.fatigue;
  }
  if (!moment(actor, defender, onDawn)) return;
  const energy = energyAfterCut(energyForTurn(turn), actor.cut);
  actor.cut = 0;
  const { plays, remainingDeck, energyLeft } = chooseOpponentPlays(
    actor.deck, actor.field.length, energy, MAX_FIELD_SIZE, actor.field,
  );
  actor.deck = remainingDeck;
  playCards(actor, defender, plays, random);
  // What the cards left over goes on the moves, the way Chuck spends his on
  // Normal: down the line. The neutral player again, on both sides.
  actor.energy = energyLeft;
  moment(actor, defender, pressMoves);
  swing(actor, defender, random);
  if (!moment(actor, defender, onDusk)) return;
  actor.hp = Math.min(actor.maxHp, actor.hp + tabTip(actor.field));
  actor.field = readyCreatures(actor.field);
};

/**
 * One game. `deckA` and `deckB` are card objects. Returns 'a', 'b', or 'draw'.
 */
export const simulateGame = (deckA, deckB, random = Math.random) => {
  const a = makeSide(deckA, 'a', random);
  const b = makeSide(deckB, 'b', random);
  for (let turn = 1; turn <= SIM_MAX_TURNS && a.hp > 0 && b.hp > 0; turn += 1) {
    takeTurn(a, b, turn, random);
    if (a.hp <= 0 || b.hp <= 0) break;
    takeTurn(b, a, turn, random);
  }
  if (a.hp <= 0 && b.hp <= 0) return 'draw';
  if (b.hp <= 0) return 'a';
  if (a.hp <= 0) return 'b';
  if (a.hp === b.hp) return 'draw';
  return a.hp > b.hp ? 'a' : 'b';
};

const sampleDeck = (pool, size, random) => {
  const bag = [...pool];
  const deck = [];
  while (deck.length < size && bag.length) {
    const i = Math.floor(random() * bag.length);
    deck.push(bag.splice(i, 1)[0]);
  }
  return deck;
};

/**
 * `games` random matchups. A card in both decks is ignored for that game,
 * so a mirror does not drag everyone toward 50%.
 */
export const simulateField = ({ games = 2000, seed = 1, deckSize = 10, pool = ALL_CARDS } = {}) => {
  const random = mulberry32(seed);
  const tally = new Map();
  const note = (deck, won) => {
    for (const id of new Set(deck.map((c) => c.id))) {
      const row = tally.get(id) || { id, wins: 0, games: 0 };
      row.games += 1;
      if (won) row.wins += 1;
      tally.set(id, row);
    }
  };
  let draws = 0;
  for (let n = 0; n < games; n += 1) {
    const a = sampleDeck(pool, deckSize, random);
    const b = sampleDeck(pool, deckSize, random);
    const shared = new Set(a.map((c) => c.id).filter((id) => b.some((c) => c.id === id)));
    const result = simulateGame(a, b, random);
    if (result === 'draw') draws += 1;
    note(a.filter((c) => !shared.has(c.id)), result === 'a');
    note(b.filter((c) => !shared.has(c.id)), result === 'b');
  }
  const rows = [...tally.values()].map((row) => ({
    ...row,
    name: pool.find((c) => c.id === row.id)?.name ?? String(row.id),
    rate: row.games ? row.wins / row.games : 0,
  })).sort((x, y) => y.rate - x.rate);
  return { games, draws, rows };
};
