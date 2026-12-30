// Headless house fights. The same deal and the same engine the board and
// verify-house-reward use, driven by a scripted player instead of a finger.
// No Math.random: a seed plus a policy is the whole fight.
//
// Two policies, both on the new-save deck:
//   new        keeps the hand, plays one card (a draw spell before a body),
//              hits the first blocker, and never rallies. The draw spells
//              empty a ten-card deck, which is where the fatigue losses come from.
//   competent  mulligans a dead heal, develops the best body, trades when
//              the trade kills, rallies a full gauge, and will not draw
//              the deck out from under itself.

import { canAttack, canSwingFace, damageToCreatureHp, effectiveAttack, effectiveCost, getValidTargets } from '../utils/battleUtils.js';
import { canRally, cardWouldDoSomething, MAX_FIELD_SIZE } from '../components/GameBoard/turn.js';
import { rewardCatalog } from './houseCards.js';
import { lookupCards, prepareHouseDeal } from './houseDeal.js';
import { applyHouseIntent, createHouseFight, HOUSE_MAX_ACTIONS, HOUSE_MAX_TURNS } from './houseBattle.js';
import { bestPress, readyMoves } from './moves.js';

/** The deck a brand-new save has equipped. gameStore's initial currentDeck. */
export const STARTER_DECK_IDS = Object.freeze([1, 2, 3, 4, 5, 6, 30, 40, 41, 42]);

export const HOUSE_POLICIES = Object.freeze(['new', 'competent']);

const PLAYER_MAX = 30;

let catalogCache = null;
function catalog() {
  if (!catalogCache) catalogCache = rewardCatalog();
  return catalogCache;
}

const hpOf = (card) => card.currentHp ?? card.defense ?? 0;

const wouldDo = (card, state) => {
  if (card.type !== 'special' && state.player.field.length >= MAX_FIELD_SIZE) return false;
  return cardWouldDoSomething(card, {
    field: state.player.field,
    health: state.player.hp,
    maxHealth: PLAYER_MAX,
    deckSize: state.player.deck.length,
  });
};

const affordable = (state) => state.player.hand.filter((card) => (
  effectiveCost(card, state.player.field) <= state.player.energy && wouldDo(card, state)
));

function mulliganNew() {
  // The mulligan is a second decision. A new player confirms the hand.
  return [];
}

function mulliganCompetent(state) {
  return state.player.hand
    .filter((card) => card.effect === 'heal' || (card.cost ?? 0) >= 4)
    .map((card) => card.instanceId);
}

function playNew(state) {
  // One card, then End Turn. A draw spell comes out before a body: it is the
  // card that says it does something immediately, and it is how a new player
  // empties a ten-card deck. A heal waits until the bar is already low.
  const cards = affordable(state);
  const draw = cards.find((card) => card.effect === 'draw' && state.player.deck.length > 0);
  if (draw) return { t: 'play', i: draw.instanceId };
  let best = null;
  let bestCost = Infinity;
  for (const card of cards) {
    if (card.effect === 'heal' && state.player.hp > 8) continue;
    const cost = effectiveCost(card, state.player.field);
    if (cost >= bestCost) continue;
    best = card;
    bestCost = cost;
  }
  return best ? { t: 'play', i: best.instanceId } : null;
}

function playCompetent(state) {
  const cards = affordable(state);
  if (cards.length === 0) return null;
  const field = state.player.field;
  if (state.player.hp <= 16) {
    const heal = cards.filter((card) => card.effect === 'heal')
      .sort((a, b) => (b.amount || 0) - (a.amount || 0))[0];
    if (heal) return { t: 'play', i: heal.instanceId };
  }
  const creatures = cards.filter((card) => card.type === 'action');
  if (creatures.length > 0 && field.length < MAX_FIELD_SIZE) {
    const pressed = state.opponent.field.some((card) => card.type === 'action' && !card.stealthActive);
    const haveTaunt = field.some((card) => card.ability === 'taunt');
    const ranked = creatures.map((card) => {
      let score = (card.attack || 0) + (card.defense || 0) - effectiveCost(card, field);
      if (card.ability === 'taunt' && pressed && !haveTaunt) score += 5;
      return { card, score };
    }).sort((a, b) => b.score - a.score);
    return { t: 'play', i: ranked[0].card.instanceId };
  }
  if (field.length < MAX_FIELD_SIZE) {
    const trap = cards.find((card) => card.type === 'trap');
    if (trap) return { t: 'play', i: trap.instanceId };
  }
  if (state.player.deck.length > 3 && state.player.hand.length <= 2) {
    const draw = cards.filter((card) => card.effect === 'draw')
      .sort((a, b) => effectiveCost(a, field) - effectiveCost(b, field))[0];
    if (draw) return { t: 'play', i: draw.instanceId };
  }
  if (state.player.hp < PLAYER_MAX) {
    const heal = cards.find((card) => card.effect === 'heal');
    if (heal && state.player.hp <= 22) return { t: 'play', i: heal.instanceId };
  }
  return null;
}

function attackNew(state) {
  const attackers = state.player.field.filter(canAttack);
  if (attackers.length === 0) return null;
  const targets = getValidTargets(state.player.field, state.opponent.field);
  if (targets.length === 0) {
    const face = attackers.find(canSwingFace);
    return face ? { t: 'attack', a: face.instanceId, g: 'face' } : null;
  }
  return { t: 'attack', a: attackers[0].instanceId, g: targets[0].instanceId };
}

function attackCompetent(state) {
  const attackers = state.player.field.filter(canAttack);
  if (attackers.length === 0) return null;
  const targets = getValidTargets(state.player.field, state.opponent.field);
  const ctx = { health: state.player.hp };
  const field = state.player.field;
  if (targets.length === 0) {
    const face = attackers.filter(canSwingFace)
      .sort((a, b) => effectiveAttack(b, field, ctx) - effectiveAttack(a, field, ctx));
    return face.length ? { t: 'attack', a: face[0].instanceId, g: 'face' } : null;
  }
  let kill = null;
  for (const attacker of attackers) {
    for (const target of targets) {
      const dmg = damageToCreatureHp(attacker, target, field, 0, ctx);
      if (dmg < hpOf(target)) continue;
      const rank = (target.attack || 0) * 100 - effectiveAttack(attacker, field, ctx);
      if (!kill || rank > kill.rank) kill = { rank, attacker, target };
    }
  }
  if (kill) return { t: 'attack', a: kill.attacker.instanceId, g: kill.target.instanceId };
  const target = targets.slice().sort((a, b) => (
    (b.attack || 0) - (a.attack || 0) || hpOf(a) - hpOf(b)
  ))[0];
  const attacker = attackers.slice().sort((a, b) => (
    effectiveAttack(b, field, ctx) - effectiveAttack(a, field, ctx)
  ))[0];
  return { t: 'attack', a: attacker.instanceId, g: target.instanceId };
}

// A bear's own move. A new player presses the first button still lit once the
// card is down and the bears have swung, whatever it does. A player who knows
// the game presses the one that helps most, with the energy the next card does
// not need, and before the swings, since half of them are about the swing.
function pressNew(state) {
  const [card] = readyMoves({ me: state.player, foe: state.opponent });
  return card ? { t: 'move', i: card.instanceId } : null;
}

function moveCompetent(state) {
  const { player, opponent } = state;
  const next = playCompetent(state);
  const card = next && player.hand.find((row) => row.instanceId === next.i);
  const energy = player.energy - (card ? effectiveCost(card, player.field) : 0);
  const press = bestPress({ me: { ...player, energy }, foe: opponent });
  return press ? { t: 'move', i: press.fired[0].id } : null;
}

function playedThisTurn(state) {
  const actions = state.actions;
  for (let i = actions.length - 1; i >= 0; i -= 1) {
    const kind = actions[i].t;
    if (kind === 'end' || kind === 'mulligan') return false;
    if (kind === 'play') return true;
  }
  return false;
}

function intentFor(state, policy) {
  if (state.phase === 'mulligan') {
    const toss = policy === 'competent' ? mulliganCompetent(state) : mulliganNew(state);
    return { t: 'mulligan', toss };
  }
  if (state.phase !== 'main') return { t: 'end' };
  if (policy === 'competent' && canRally(state.player)) return { t: 'rally' };
  const move = policy === 'competent' ? moveCompetent(state) : null;
  if (move) return move;
  const attack = policy === 'competent' ? attackCompetent(state) : attackNew(state);
  if (attack) return attack;
  // One card, then End Turn. Spending the whole bar is a lesson, not a habit.
  if (policy === 'new' && playedThisTurn(state)) return pressNew(state) || { t: 'end' };
  const play = policy === 'competent' ? playCompetent(state) : playNew(state);
  if (play) return play;
  return (policy === 'new' && pressNew(state)) || { t: 'end' };
}

// What Chuck can do with a turn. None of these is a complete pass.
const FOE_MOVES = new Set(['play', 'special', 'spent', 'hit', 'face', 'trap', 'move']);

/**
 * One seeded fight. `engine` is the locked-deal version; omit it and the
 * fight uses whatever createHouseFight does for a deal that names none.
 * @returns {{
 *   ok: boolean,
 *   won: boolean,
 *   turns: number,
 *   fatigueTaken: number,
 *   fatigueDealt: number,
 *   damageTaken: number,
 *   reason: string,
 *   playerHp: number,
 *   opponentHp: number,
 *   opponentMaxHp: number,
 *   openerAttack: number,
 *   foeTurns: number,
 *   foePasses: number,
 * }} `foePasses` is the turns he did nothing at all with cards still in his deck.
 */
export function playHouseFight({
  seed,
  difficulty = 'easy',
  policy = 'new',
  playerIds = STARTER_DECK_IDS,
  engine,
} = {}) {
  const cards = catalog();
  const prepared = prepareHouseDeal({
    seed,
    playerIds: [...playerIds],
    difficulty,
    catalog: cards,
    ...(engine != null ? { engine } : {}),
  });
  if (!prepared.ok) {
    return { ok: false, won: false, reason: prepared.reason, turns: 0, fatigueTaken: 0, fatigueDealt: 0, damageTaken: 0, playerHp: 0, opponentHp: 0, opponentMaxHp: 0, openerAttack: 0, foeTurns: 0, foePasses: 0 };
  }
  const playerCards = lookupCards(cards, prepared.deal.player_ids);
  const opponentCards = lookupCards(cards, prepared.deal.opponent_ids);
  let state = createHouseFight({
    seed,
    playerCards,
    opponentCards,
    difficulty: prepared.deal.difficulty,
    ruleId: prepared.deal.rule,
    engine: prepared.deal.engine,
  });
  const openerAttack = state.opponent.field[0]?.attack ?? 0;
  const opponentMaxHp = state.opponent.maxHp;
  let reason = 'unfinished';
  let foeTurns = 0;
  let foePasses = 0;
  for (let guard = 0; guard < HOUSE_MAX_ACTIONS && state.phase !== 'over'; guard += 1) {
    const intent = intentFor(state, policy);
    const fatigueBefore = state.stats.fatigueTaken;
    const hpBefore = state.player.hp;
    const events = intent.t === 'end' ? [] : null;
    const step = applyHouseIntent(state, intent, events);
    if (!step.ok) {
      return {
        ok: false, won: false, reason: step.reason || 'illegal', turns: state.turn,
        fatigueTaken: state.stats.fatigueTaken, fatigueDealt: state.stats.fatigueDealt,
        damageTaken: state.stats.damageTaken, playerHp: state.player.hp, opponentHp: state.opponent.hp,
        opponentMaxHp, openerAttack, foeTurns, foePasses,
      };
    }
    // A turn his own fatigue ended is not one he had.
    if (events?.length && step.state.winner !== 'player') {
      foeTurns += 1;
      const moved = events.some((event) => event.side === 'opponent' && FOE_MOVES.has(event.kind));
      if (!moved && state.opponent.deck.length > 0) foePasses += 1;
    }
    state = step.state;
    if (state.phase === 'over' && state.winner !== 'player') {
      if (state.turn > HOUSE_MAX_TURNS) reason = 'time';
      else if (state.player.hp <= 0 && state.stats.fatigueTaken > fatigueBefore && hpBefore > 0) reason = 'fatigue';
      else if (state.player.hp <= 0) reason = 'combat';
      else reason = 'other';
    }
  }
  if (state.winner === 'player') reason = 'win';
  return {
    ok: state.phase === 'over',
    won: state.winner === 'player',
    turns: state.turn,
    fatigueTaken: state.stats.fatigueTaken,
    fatigueDealt: state.stats.fatigueDealt,
    damageTaken: state.stats.damageTaken,
    reason,
    playerHp: state.player.hp,
    opponentHp: state.opponent.hp,
    opponentMaxHp,
    openerAttack,
    foeTurns,
    foePasses,
  };
}

const emptyBucket = () => ({
  fights: 0, wins: 0, turns: 0, fatigue: 0, fatigueOnLoss: 0, losses: 0,
  heavyFatigue: 0, reasons: {}, openerAttack: 0, opponentMaxHp: 0, illegal: 0,
  foeTurns: 0, foePasses: 0,
});

function addFight(bucket, fight) {
  bucket.fights += 1;
  bucket.turns += fight.turns || 0;
  bucket.fatigue += fight.fatigueTaken || 0;
  bucket.openerAttack += fight.openerAttack || 0;
  bucket.opponentMaxHp += fight.opponentMaxHp || 0;
  bucket.foeTurns += fight.foeTurns || 0;
  bucket.foePasses += fight.foePasses || 0;
  if (!fight.ok) bucket.illegal += 1;
  if (fight.won) bucket.wins += 1;
  else {
    bucket.losses += 1;
    bucket.fatigueOnLoss += fight.fatigueTaken || 0;
    if ((fight.fatigueTaken || 0) >= 20) bucket.heavyFatigue += 1;
    const reason = fight.reason || 'other';
    bucket.reasons[reason] = (bucket.reasons[reason] || 0) + 1;
  }
}

/**
 * `fights` seeded games for each policy and difficulty.
 * Seeds are `seed0 + i` (i from 0), the same series the regression test pins.
 */
export function simulateHouseFights({
  fights = 60,
  seed0 = 1,
  policies = HOUSE_POLICIES,
  difficulties = ['easy', 'normal', 'hard'],
  engine,
} = {}) {
  const rows = [];
  for (const policy of policies) {
    for (const difficulty of difficulties) {
      const bucket = emptyBucket();
      for (let i = 0; i < fights; i += 1) {
        const fight = playHouseFight({ seed: seed0 + i, difficulty, policy, engine });
        addFight(bucket, fight);
      }
      rows.push(summarize(policy, difficulty, bucket));
    }
  }
  return rows;
}

function summarize(policy, difficulty, bucket) {
  const n = bucket.fights || 1;
  const losses = bucket.losses || 1;
  return {
    policy,
    difficulty,
    fights: bucket.fights,
    wins: bucket.wins,
    winRate: bucket.wins / n,
    avgTurns: bucket.turns / n,
    avgFatigue: bucket.fatigue / n,
    avgFatigueOnLoss: bucket.losses ? bucket.fatigueOnLoss / bucket.losses : 0,
    heavyFatigueLosses: bucket.heavyFatigue,
    avgOpenerAttack: bucket.openerAttack / n,
    avgOpponentHp: bucket.opponentMaxHp / n,
    foeTurns: bucket.foeTurns,
    passShare: bucket.foeTurns ? bucket.foePasses / bucket.foeTurns : 0,
    illegal: bucket.illegal,
    reasons: bucket.reasons,
    lossShare: Object.fromEntries(
      Object.entries(bucket.reasons).map(([key, count]) => [key, count / losses]),
    ),
  };
}

export function formatHouseSim(rows) {
  const header = 'policy      diff     n  wins    rate  turns  fatigue  fatOnLoss  opener  foeHp  passes  losses';
  const lines = [header];
  for (const row of rows) {
    const reasons = Object.entries(row.reasons)
      .map(([key, count]) => `${key} ${count}`)
      .join(', ') || '—';
    lines.push(
      `${row.policy.padEnd(11)} ${row.difficulty.padEnd(8)} ${String(row.fights).padStart(2)}  ${String(row.wins).padStart(4)}  ${(row.winRate * 100).toFixed(1).padStart(5)}%  ${row.avgTurns.toFixed(1).padStart(5)}  ${row.avgFatigue.toFixed(1).padStart(7)}  ${row.avgFatigueOnLoss.toFixed(1).padStart(9)}  ${row.avgOpenerAttack.toFixed(1).padStart(6)}  ${row.avgOpponentHp.toFixed(0).padStart(5)}  ${(row.passShare * 100).toFixed(1).padStart(5)}%  ${reasons}`,
    );
  }
  return lines.join('\n');
}

/** Seeds the easy/new-player regression walks. Stable on purpose. */
export const EASY_NEW_PLAYER_SEEDS = Object.freeze(
  Array.from({ length: 40 }, (_, i) => i + 1),
);

export function easyNewPlayerWinRate({ seeds = EASY_NEW_PLAYER_SEEDS, engine } = {}) {
  let wins = 0;
  for (const seed of seeds) {
    if (playHouseFight({ seed, difficulty: 'easy', policy: 'new', engine }).won) wins += 1;
  }
  return wins / seeds.length;
}
