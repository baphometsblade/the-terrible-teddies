// A house, practice, or nightly fight as a pure function of a server seed,
// the dealt cards, and the player's action log. The board plays this when
// the server issued the seed. The reward edge function replays the same
// function and pays only what the replay says happened.
//
// No Math.random, no clock, no gems. Random calls go through the seed.

import { nextRandom, hashString } from './combat/rng.js';
import { shuffleWith, applyMulligan, mulliganOpponentDeck } from './mulligan.js';
import {
  canAttack, canSwingFace, effectiveAttack, effectiveCost, getValidTargets,
  pickBlackoutTarget, rallyField, readyCreatures, resolveCreatureHit, stampSwing,
} from '../utils/battleUtils.js';
import { resolveArrival } from './arrivals.js';
import {
  applyInterest, commitBarSpecial, energyAfterCut, payTab, playPlainSpecial, pourExtra, tabTip,
} from './barService.js';
import { fatigueForEmptyDraw } from './fatigue.js';
import { bossMends, houseRuleById, BOSS_CARD, BOSS_HEAL } from './houseRules.js';
import { battleCoins } from './battleCoins.js';
import { planAttackTarget, planOpponentPlays, orderAttackers } from '../utils/opponentMind.js';
import {
  MAX_FIELD_SIZE, MAX_HAND_SIZE, MOMENTUM_MAX, openerFirst, playerEnergyForTurn,
} from '../components/GameBoard/turn.js';
import { nightOn } from './dailyFight.js';
import {
  capSwings, chuckEnergy, difficultyProfile, engineVersion, fatigueDue, hasDifficulty, hasMoves, HOUSE_ENGINE_VERSION,
} from './houseEngine.js';
import {
  onArrive, onDawn, onDusk, onFace, onSwing, pressMoves, stampMove, tallyMoves, doMove,
} from './moves.js';

export const HOUSE_BATTLE_XP = Object.freeze({ win: 50, loss: 20 });
export const HOUSE_MAX_TURNS = 80;
export const HOUSE_MAX_ACTIONS = 400;
const PLAYER_MAX = 30;

function roll(state) {
  const next = nextRandom(state.rng >>> 0);
  state.rng = next.state;
  return next.value;
}

function rngOf(state) {
  return () => roll(state);
}

// The fight is plain data all the way down. structuredClone does the same job,
// but Safari only has it from 15.4, and this runs on every move of a fight:
// on iOS 15.0 to 15.3 the board threw at the first card played.
function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (value === null || typeof value !== 'object') return value;
  const copy = {};
  for (const key of Object.keys(value)) copy[key] = clone(value[key]);
  return copy;
}

function over(state, winner) {
  state.phase = 'over';
  state.winner = winner;
}

function dead(state) {
  if (state.opponent.hp <= 0) {
    over(state, 'player');
    return true;
  }
  if (state.player.hp <= 0) {
    over(state, 'opponent');
    return true;
  }
  return false;
}

function stampPlayer(card, index) {
  return {
    ...card,
    currentHp: card.defense ?? 0,
    instanceId: `p-${card.id}-${index}`,
    summoningSick: false,
    hasAttacked: false,
  };
}

function stampOpponent(card, index, mods) {
  if (mods.boss) {
    return {
      ...card,
      instanceId: 'o-boss',
      currentHp: card.defense ?? 0,
      summoningSick: true,
      hasAttacked: false,
    };
  }
  const attack = Math.max(1, (card.attack || 0) + mods.attackMod + mods.attackBump);
  const defense = Math.max(1, (card.defense || 0) + mods.defenseMod);
  return {
    ...card,
    attack,
    defense,
    currentHp: defense,
    instanceId: `o-${card.id}-${index}`,
    summoningSick: false,
    hasAttacked: false,
  };
}

function enter(card) {
  return {
    ...card,
    currentHp: card.currentHp ?? card.defense ?? 0,
    summoningSick: card.type === 'action',
    hasAttacked: false,
    ...(card.ability === 'stealth' ? { stealthActive: true } : {}),
  };
}

/**
 * What happened, in the order it happened, for a board that wants to show it.
 *
 * The state is all the server reads and all the hash covers, and a state says
 * where the table ended up, not how it got there. A caller that wants the way
 * there passes an array, and each step below adds one entry to it: its `kind`,
 * the facts of that step, and the `table` as it stood right after it. With no
 * array nothing is recorded. Either way the fight is the same one: recording
 * reads the state, never writes to it and never touches its dice
 * (houseBattle.events.test.js plays both and compares).
 *
 * `live` is for the opponent's wave, which works on copies and writes them
 * back at the end: what the seats do not hold yet.
 */
function record(events, state, kind, facts = {}, live = {}) {
  if (!events) return;
  events.push({
    kind,
    ...facts,
    table: {
      playerHp: Math.max(0, live.playerHp ?? state.player.hp),
      opponentHp: Math.max(0, live.opponentHp ?? state.opponent.hp),
      playerField: live.playerField ?? state.player.field,
      opponentField: live.opponentField ?? state.opponent.field,
    },
  });
}

/**
 * Deal a fight. `playerCards` and `opponentCards` are catalog rows in the
 * committed order, before this seed shuffles them. `nightly` is the
 * modifier (`extraEnergy`, `fatigueFromTurn`, `startingHealth`,
 * `opponentAttack`) or null, and is read as this engine version plays it.
 * `events` takes the opponent's own mulligan (see
 * `record`), which no state keeps.
 */
export function createHouseFight({
  seed,
  playerCards,
  opponentCards,
  difficulty = 'normal',
  ruleId = 'standard',
  nightly: night = null,
  engine = HOUSE_ENGINE_VERSION,
  events = null,
}) {
  const rule = houseRuleById(ruleId);
  const version = engineVersion(engine);
  const diffName = hasDifficulty(version, difficulty) ? difficulty : 'normal';
  const nightly = nightOn(night, version);
  const config = difficultyProfile(version, diffName);
  const state = {
    rng: seed >>> 0,
    seed: seed >>> 0,
    turn: 1,
    phase: 'mulligan',
    winner: null,
    engine: version,
    difficulty: diffName,
    rule: {
      id: rule.id, hp: rule.hp || 0, energy: rule.energy || 0, damage: rule.damage || 0,
      boss: rule.boss === true, chuckHp: rule.chuckHp || 0,
    },
    nightly: nightly ? {
      id: nightly.id || null,
      extraEnergy: nightly.extraEnergy || 0,
      fatigueFromTurn: nightly.fatigueFromTurn || null,
      startingHealth: nightly.startingHealth || null,
      opponentAttack: nightly.opponentAttack || 0,
    } : null,
    fatigueFromTurn: config.fatigueFromTurn,
    actions: [],
    player: {
      hp: 30, maxHp: PLAYER_MAX, energy: 0, momentum: 0, fatigue: 0,
      hand: [], deck: [], field: [], tab: 0, cut: 0,
    },
    opponent: {
      hp: 30, maxHp: 30, fatigue: 0, deck: [], field: [], tab: 0, cut: 0,
    },
    stats: {
      damageDealt: 0, healingDone: 0, cardsPlayed: 0, damageTaken: 0,
      fatigueTaken: 0, fatigueDealt: 0,
    },
  };

  const mods = {
    attackMod: nightly ? 0 : config.attackMod,
    defenseMod: nightly ? 0 : config.defenseMod,
    attackBump: nightly?.opponentAttack || 0,
    boss: false,
  };
  // Before version 4 no card is stamped, so nothing below ever finds a move.
  const withMove = hasMoves(version) ? stampMove : (card) => card;
  const players = (playerCards || []).map((card, index) => withMove(stampPlayer(card, index)));
  let foes = (opponentCards || []).map((card, index) => withMove(stampOpponent(card, index, mods)));
  state.player.deck = shuffleWith(players, rngOf(state));
  foes = shuffleWith(foes, rngOf(state));
  if (state.rule.boss) {
    const boss = withMove(stampOpponent(BOSS_CARD, 0, { ...mods, boss: true, attackMod: 0, defenseMod: 0, attackBump: 0 }));
    foes = [boss, ...foes.slice(0, 7)];
  }
  // The opener is a card that sits on a table. A crew and a ghost deck both hold
  // heals and draws, and a special set down there is a target with no health
  // that nothing can clear (the board's own deal asks the same question). With
  // nothing but specials the table starts empty and the whole deck is still to
  // be drawn, so nothing is sliced off it.
  const seated = openerFirst(foes);
  const opener = seated.opener;
  state.opponent.field = opener ? [{ ...opener, summoningSick: true }] : [];
  const mulled = mulliganOpponentDeck(opener ? seated.deck.slice(1) : seated.deck, { random: rngOf(state) });
  state.opponent.deck = mulled.deck;

  const start = (nightly?.startingHealth ?? 30) + state.rule.hp;
  const healthMod = nightly ? 0 : config.healthMod;
  state.player.hp = start;
  state.opponent.hp = start + healthMod + state.rule.chuckHp;
  state.opponent.maxHp = state.opponent.hp;
  state.player.energy = playerEnergyForTurn(1, { modifier: nightly, rule: state.rule });

  state.player.hand = state.player.deck.slice(0, 5);
  state.player.deck = state.player.deck.slice(5);
  record(events, state, 'mulligan', { side: 'opponent', tossed: mulled.tossed });
  return state;
}

const ACROSS = { player: 'opponent', opponent: 'player' };

/**
 * Let the bears' own moves go off. `hook` is one of the moments in moves.js,
 * handed the table with `side` as `me`; what it answers is written back, counted
 * and recorded one firing at a time. A fight with no moves in it comes back from
 * every hook untouched.
 *
 * The board calls this too, for a fight it deals itself (GameBoard's seatedNow).
 */
export function moveMoment(state, side, events, hook) {
  const seats = { me: state[side], foe: state[ACROSS[side]] };
  // Chuck's deck is not a hand's worth of cards to him, so he has no `hand`.
  const view = (seat) => ({
    field: seat.field, hp: seat.hp, maxHp: seat.maxHp, cut: seat.cut,
    ...(seat.energy === undefined ? {} : { energy: seat.energy }),
    ...(seat.hand ? { hand: seat.hand, deck: seat.deck } : {}),
  });
  const after = hook({ me: view(seats.me), foe: view(seats.foe) });
  if (!after || after.fired.length === 0) return after;
  for (const key of ['me', 'foe']) Object.assign(seats[key], after[key]);
  const sum = tallyMoves(after.fired);
  const [mine, theirs] = side === 'player' ? [sum.me, sum.foe] : [sum.foe, sum.me];
  state.stats.damageDealt += mine.dealt;
  state.stats.healingDone += mine.healed;
  state.stats.damageTaken += theirs.face;
  for (const one of after.fired) {
    const at = side === 'player' ? { player: one.table.me, opponent: one.table.foe } : { player: one.table.foe, opponent: one.table.me };
    record(events, state, 'move', {
      side: one.mine ? side : ACROSS[side], card: { instanceId: one.id, name: one.name }, move: one.move, did: one.did, down: one.down,
    }, {
      playerHp: at.player.hp, opponentHp: at.opponent.hp, playerField: at.player.field, opponentField: at.opponent.field,
    });
  }
  dead(state);
  return after;
}

function drawFor(state, side, events) {
  const seat = state[side];
  const clock = fatigueDue({
    deckEmpty: seat.deck.length === 0,
    turn: state.turn,
    nightlyFrom: state.nightly?.fatigueFromTurn,
    profileFrom: state.fatigueFromTurn,
  });
  if (clock) {
    const amount = fatigueForEmptyDraw(seat.fatigue);
    seat.fatigue = amount;
    const before = seat.hp;
    seat.hp = Math.max(0, seat.hp - amount);
    const dealt = before - seat.hp;
    if (side === 'player') {
      state.stats.damageTaken += dealt;
      state.stats.fatigueTaken += dealt;
    } else {
      state.stats.damageDealt += dealt;
      state.stats.fatigueDealt += dealt;
    }
    record(events, state, 'fatigue', { side, amount });
  }
  if (dead(state)) return;
  if (side !== 'player') return;
  let drawn = null;
  const full = seat.deck.length > 0 && seat.hand.length >= MAX_HAND_SIZE;
  if (seat.deck.length > 0 && seat.hand.length < MAX_HAND_SIZE) {
    drawn = seat.deck[0];
    seat.hand = [...seat.hand, seat.deck[0]];
    seat.deck = seat.deck.slice(1);
  }
  seat.field = seat.field.map((card) => ({ ...card, stealthActive: false }));
  record(events, state, 'draw', { side, card: drawn, full });
}

function beginPlayerTurn(state, events) {
  const due = state.player.tab;
  state.player.tab = 0;
  if (due) {
    const bill = payTab(state.player.hp, due);
    state.player.hp = bill.health;
    record(events, state, 'tab', { side: 'player', due, paid: bill.paid });
  }
  if (dead(state)) return;
  state.turn += 1;
  if (state.turn > HOUSE_MAX_TURNS) {
    over(state, 'opponent');
    record(events, state, 'limit', { turns: HOUSE_MAX_TURNS });
    return;
  }
  // The same number the rail shows beside the energy left and the board's own
  // deal grants (turn.js): the curve, the night's opening bonus and the house
  // rule's energy, capped. A second copy of it is how the rail once said "4/3".
  state.player.energy = energyAfterCut(
    playerEnergyForTurn(state.turn, { modifier: state.nightly, rule: state.rule }),
    state.player.cut,
  );
  state.player.cut = 0;
  record(events, state, 'turn', { turn: state.turn, energy: state.player.energy });
  drawFor(state, 'player', events);
  if (state.phase === 'over') return;
  state.phase = 'main';
  moveMoment(state, 'player', events, onDawn);
}

const hitFacts = (hit) => ({ dmg: hit.dmg, overkill: hit.overkill || 0, survivor: hit.survivor || null });

const arrivalFacts = (arrival) => ({
  logs: arrival.logs || [],
  healing: arrival.healing || 0,
  damage: arrival.damageToEnemy || 0,
});

function opponentEnergy(state) {
  const base = chuckEnergy(state.engine, state.difficulty, state.turn, state.nightly);
  const night = state.turn === 1 ? (state.nightly?.extraEnergy || 0) : 0;
  return energyAfterCut(base + state.rule.energy + night, state.opponent.cut);
}

// The player's bears as Chuck's turn finds them. The end of the player's turn
// has readied them already. Versions 1 and 2 readied them a second time here,
// which woke a Hungover bear before the turn it has to sit out.
const playerAsFound = (state) => (state.engine >= 3 ? state.player.field : readyCreatures(state.player.field));

function runOpponent(state, events) {
  const foe = state.opponent;
  foe.field = foe.field.map((card) => ({ ...card, stealthActive: false }));
  record(events, state, 'foe-turn');
  drawFor(state, 'opponent', events);
  if (state.phase === 'over') return;
  if (state.rule.boss && bossMends(foe.field)) {
    const room = Math.max(0, foe.maxHp - foe.hp);
    const healed = Math.min(BOSS_HEAL, room);
    if (healed > 0) {
      foe.hp = Math.min(foe.maxHp, foe.hp + healed);
      record(events, state, 'mend', { side: 'opponent', healed });
    }
  }
  const owed = foe.tab;
  const bill = payTab(foe.hp, foe.tab);
  foe.tab = 0;
  foe.hp = bill.health;
  if (owed) record(events, state, 'tab', { side: 'opponent', due: owed, paid: bill.paid });
  if (dead(state)) return;
  moveMoment(state, 'opponent', events, onDawn);
  if (state.phase === 'over') return;

  const energy = opponentEnergy(state);
  foe.cut = 0;
  const { plays, remainingDeck, energyLeft } = planOpponentPlays({
    difficulty: state.difficulty,
    deck: foe.deck,
    field: foe.field,
    energy,
    maxField: MAX_FIELD_SIZE,
    enemyField: playerAsFound(state),
    ownHp: foe.hp,
    maxHp: foe.maxHp,
    engine: state.engine,
  });
  foe.deck = remainingDeck;

  let side = {
    health: foe.hp,
    maxHealth: foe.maxHp,
    field: foe.field,
    deck: foe.deck,
    hand: [],
    handRoom: 0,
  };
  const bodies = [];
  for (const card of plays) {
    // Every special is spent on the spot: the bar's own and the plain ones (a
    // heal, a draw, a buff), which no other resolver here settled, so they used
    // to land on his table as creatures with no health. A card that is not a
    // special falls through as a body.
    const committed = playPlainSpecial(side, card) || commitBarSpecial(side, card);
    if (!committed) {
      bodies.push(card);
      continue;
    }
    side = {
      ...side,
      health: committed.health,
      field: committed.field,
      deck: committed.deck,
    };
    if (committed.energyCut) state.player.cut += committed.energyCut;
    if (committed.due) foe.tab += committed.due;
    record(events, state, 'special', { side: 'opponent', card, result: committed }, {
      opponentHp: side.health, opponentField: side.field,
    });
  }
  let wavePlayer = playerAsFound(state);
  let waveOpp = [...side.field];
  let wavePlayerHp = state.player.hp;
  let waveOppHp = side.health;
  const waveNow = () => ({
    playerHp: wavePlayerHp, opponentHp: waveOppHp, playerField: wavePlayer, opponentField: waveOpp,
  });
  for (const raw of bodies) {
    const card = enter(raw);
    if (card.type !== 'action') {
      // A trap goes face down on the table. A special whose effect nothing
      // resolves is spent here instead: it must never sit among the creatures,
      // where it would be a target nobody can kill.
      if (card.type === 'trap') waveOpp = [...waveOpp, card];
      record(events, state, card.type === 'trap' ? 'play' : 'spent', { side: 'opponent', card }, waveNow());
      continue;
    }
    const arrival = resolveArrival({
      card,
      ownField: [...waveOpp, card],
      enemyField: wavePlayer,
      ownHp: waveOppHp,
      enemyHp: wavePlayerHp,
      maxHp: foe.maxHp,
      random: rngOf(state),
    });
    waveOpp = arrival.ownField;
    wavePlayer = arrival.enemyField;
    waveOppHp = arrival.ownHp;
    wavePlayerHp = arrival.enemyHp;
    if (arrival.damageToEnemy) state.stats.damageTaken += arrival.damageToEnemy;
    record(events, state, 'play', { side: 'opponent', card, arrival: arrivalFacts(arrival) }, waveNow());
    if (!hasMoves(state.engine)) continue;
    foe.hp = waveOppHp;
    foe.field = waveOpp;
    state.player.field = wavePlayer;
    state.player.hp = wavePlayerHp;
    if (dead(state)) return;
    moveMoment(state, 'opponent', events, (table) => onArrive(table, card.instanceId));
    if (state.phase === 'over') return;
    waveOppHp = foe.hp;
    waveOpp = foe.field;
    wavePlayer = state.player.field;
    wavePlayerHp = state.player.hp;
  }
  foe.hp = waveOppHp;
  foe.field = waveOpp;
  foe.deck = side.deck;
  state.player.field = wavePlayer;
  state.player.hp = wavePlayerHp;
  if (dead(state)) return;
  if (hasMoves(state.engine)) {
    foe.energy = energyLeft;
    moveMoment(state, 'opponent', events, (table) => pressMoves(table, state.difficulty));
    delete foe.energy;
    playWave(state, events);
    return;
  }

  const aura = waveOpp;
  const swingCap = difficultyProfile(state.engine, state.difficulty).swings;
  const ordered = orderAttackers({
    difficulty: state.difficulty,
    attackers: waveOpp.filter(canAttack),
    attackerField: aura,
    enemyField: state.player.field,
    health: foe.hp,
    bonus: state.rule.damage || 0,
  });
  const swingers = capSwings(ordered, swingCap);
  let faceDamage = 0;
  let trapDamage = 0;
  const interestHits = new Map();
  const hungoverSwung = [];
  let live = state.player.field;
  const tableNow = () => ({
    playerHp: state.player.hp - faceDamage, opponentHp: foe.hp - trapDamage, playerField: live,
  });
  for (let index = 0; index < swingers.length; index += 1) {
    const card = swingers[index];
    const targets = getValidTargets(aura, live);
    if (targets.length > 0) {
      const target = card.ability === 'blackout'
        ? pickBlackoutTarget(targets, rngOf(state))
        : planAttackTarget({
          difficulty: state.difficulty,
          attacker: card,
          targets,
          attackerField: aura,
          company: swingers.slice(index + 1),
          health: foe.hp,
          bonus: state.rule.damage || 0,
        });
      if (!target) {
        record(events, state, 'hold', { side: 'opponent', card }, tableNow());
        continue;
      }
      if (card.ability === 'hungover') hungoverSwung.push(card.instanceId);
      const hit = resolveCreatureHit(card, target, aura, state.rule.damage || 0, { health: foe.hp });
      if (hit.survivor) {
        live = live.map((row) => (row.instanceId === target.instanceId ? hit.survivor : row));
      } else {
        live = live.filter((row) => row.instanceId !== target.instanceId);
        faceDamage += hit.overkill;
      }
      record(events, state, 'hit', { side: 'opponent', attacker: card, target, ...hitFacts(hit) }, tableNow());
      continue;
    }
    if (!canSwingFace(card)) continue;
    if (card.ability === 'hungover') hungoverSwung.push(card.instanceId);
    const trap = live.find((row) => row.type === 'trap');
    if (trap) {
      trapDamage += trap.amount || 3;
      live = live.filter((row) => row.instanceId !== trap.instanceId);
      const taxed = applyInterest(card, trap);
      if (taxed.attack !== card.attack) interestHits.set(card.instanceId, taxed.attack);
      record(events, state, 'trap', {
        side: 'opponent', attacker: card, trap, damage: trap.amount || 3, taxed: card.attack - taxed.attack,
      }, tableNow());
    } else {
      const dmg = effectiveAttack(card, aura, { health: foe.hp }) + (state.rule.damage || 0);
      const standing = state.player.hp - faceDamage;
      faceDamage += dmg;
      record(events, state, 'face', { side: 'opponent', attacker: card, dmg, killed: standing > 0 && dmg >= standing }, tableNow());
    }
  }
  state.player.field = live;
  state.player.hp = Math.max(0, state.player.hp - faceDamage);
  state.stats.damageTaken += faceDamage;
  foe.hp = Math.max(0, foe.hp - trapDamage);
  state.stats.damageDealt += trapDamage;
  foe.field = readyCreatures(foe.field.map((card) => {
    const attack = interestHits.has(card.instanceId) ? interestHits.get(card.instanceId) : card.attack;
    const next = attack === card.attack ? card : { ...card, attack };
    return hungoverSwung.includes(card.instanceId) ? { ...next, pendingHangover: true } : next;
  }));
  closeOpponentTurn(state, events, false);
}

/**
 * Chuck's wave where bears have moves. A move goes off between one swing and the
 * next, so each swing here is written to the seats as it lands (the older wave
 * above adds its swings up and pays them all at the end) and each bear is looked
 * up again when its turn comes: it may have gone down, been put to sleep, or
 * earned another go.
 */
function swingWithMoves(state, events) {
  const foe = state.opponent;
  const { player } = state;
  const bonus = state.rule.damage || 0;
  const standing = (id) => foe.field.find((row) => row.instanceId === id);
  const ordered = orderAttackers({
    difficulty: state.difficulty,
    attackers: foe.field.filter(canAttack),
    attackerField: foe.field,
    enemyField: player.field,
    health: foe.hp,
    bonus,
  });
  const queue = capSwings(ordered, difficultyProfile(state.engine, state.difficulty).swings)
    .map((card) => card.instanceId);
  while (queue.length > 0 && state.phase !== 'over') {
    const id = queue.shift();
    const card = standing(id);
    if (!card || !canAttack(card)) continue;
    const targets = getValidTargets(foe.field, player.field);
    const spend = (row) => { foe.field = foe.field.map((c) => (c.instanceId === id ? stampSwing(row(c)) : c)); };
    if (targets.length > 0) {
      const target = card.ability === 'blackout'
        ? pickBlackoutTarget(targets, rngOf(state))
        : planAttackTarget({
          difficulty: state.difficulty,
          attacker: card,
          targets,
          attackerField: foe.field,
          company: queue.map(standing).filter(Boolean),
          health: foe.hp,
          bonus,
        });
      if (!target) {
        record(events, state, 'hold', { side: 'opponent', card });
        continue;
      }
      const hit = resolveCreatureHit(card, target, foe.field, bonus, { health: foe.hp });
      player.field = hit.survivor
        ? player.field.map((row) => (row.instanceId === target.instanceId ? hit.survivor : row))
        : player.field.filter((row) => row.instanceId !== target.instanceId);
      if (!hit.survivor) {
        player.hp = Math.max(0, player.hp - hit.overkill);
        state.stats.damageTaken += hit.overkill;
      }
      spend((row) => row);
      record(events, state, 'hit', { side: 'opponent', attacker: card, target, ...hitFacts(hit) });
      if (dead(state)) return;
      moveMoment(state, 'opponent', events, (table) => onSwing(table, card, target));
      // It put that bear down and earned another go: it takes it now.
      const again = standing(id);
      if (again?.movedAgain && canAttack(again)) queue.unshift(id);
      continue;
    }
    if (!canSwingFace(card)) continue;
    const trap = player.field.find((row) => row.type === 'trap');
    if (trap) {
      const damage = trap.amount || 3;
      foe.hp = Math.max(0, foe.hp - damage);
      state.stats.damageDealt += damage;
      player.field = player.field.filter((row) => row.instanceId !== trap.instanceId);
      const taxed = applyInterest(card, trap);
      spend((row) => (taxed.attack === card.attack ? row : { ...row, attack: taxed.attack }));
      record(events, state, 'trap', {
        side: 'opponent', attacker: card, trap, damage, taxed: card.attack - taxed.attack,
      });
      if (dead(state)) return;
      continue;
    }
    const dmg = effectiveAttack(card, foe.field, { health: foe.hp }) + bonus;
    const before = player.hp;
    player.hp = Math.max(0, player.hp - dmg);
    state.stats.damageTaken += dmg;
    spend((row) => row);
    record(events, state, 'face', { side: 'opponent', attacker: card, dmg, killed: dmg >= before });
    if (dead(state)) return;
    moveMoment(state, 'opponent', events, (table) => onFace(table, card));
  }
}

/**
 * His swings, what his bears do as his turn ends, and the close of it. The board
 * plays his turn with this as well when it deals the fight itself.
 */
export function playWave(state, events) {
  if (state.phase !== 'over') swingWithMoves(state, events);
  if (state.phase !== 'over') moveMoment(state, 'opponent', events, onDusk);
  if (state.phase !== 'over') closeOpponentTurn(state, events);
}

/** His bears are readied for his next turn, and the tab he is owed is paid. */
function closeOpponentTurn(state, events, ready = true) {
  const foe = state.opponent;
  if (ready) foe.field = readyCreatures(foe.field);
  record(events, state, 'settle', { side: 'opponent' });
  const tip = tabTip(foe.field);
  if (tip) {
    const before = foe.hp;
    foe.hp = Math.min(foe.maxHp, foe.hp + tip);
    if (foe.hp > before) record(events, state, 'tip', { side: 'opponent', healed: foe.hp - before });
  }
  dead(state);
}

function playSpecial(state, card, events) {
  const player = state.player;
  const hand = player.hand.filter((row) => row.instanceId !== card.instanceId);
  const bar = commitBarSpecial({
    health: player.hp,
    maxHealth: PLAYER_MAX,
    field: player.field,
    deck: player.deck,
    hand,
    handRoom: Math.max(0, MAX_HAND_SIZE - hand.length),
  }, card);
  if (bar) {
    player.hp = bar.health;
    player.field = bar.field;
    player.deck = bar.deck;
    player.hand = bar.hand;
    state.stats.healingDone += bar.healed || 0;
    if (bar.energyCut) state.opponent.cut += bar.energyCut;
    if (bar.due) player.tab += bar.due;
    record(events, state, 'special', { side: 'player', card, result: bar });
    return;
  }
  if (card.effect === 'heal') {
    const amount = (card.amount || 0) + pourExtra(player.field);
    const healed = Math.min(PLAYER_MAX, player.hp + amount) - player.hp;
    player.hp = Math.min(PLAYER_MAX, player.hp + amount);
    state.stats.healingDone += Math.max(0, healed);
    record(events, state, 'special', { side: 'player', card, plain: { healed: Math.max(0, healed) } });
  } else if (card.effect === 'draw') {
    const room = Math.max(0, MAX_HAND_SIZE - hand.length);
    const n = Math.min(card.amount || 0, player.deck.length, room);
    player.hand = [...hand, ...player.deck.slice(0, n)];
    player.deck = player.deck.slice(n);
    record(events, state, 'special', { side: 'player', card, plain: { drawn: n } });
  } else if (card.effect === 'buff') {
    player.hand = hand;
    player.field = player.field.map((row) => ({ ...row, attack: row.attack + (card.amount || 0) }));
    record(events, state, 'special', { side: 'player', card, plain: { buff: card.amount || 0 } });
  } else {
    player.hand = hand;
    record(events, state, 'spent', { side: 'player', card });
  }
}

function playCard(state, instanceId, events) {
  const player = state.player;
  const card = player.hand.find((row) => row.instanceId === instanceId);
  if (!card) return fail('bad_card');
  const cost = effectiveCost(card, player.field);
  if (player.energy < cost) return fail('energy');
  if (card.type !== 'special' && player.field.length >= MAX_FIELD_SIZE) return fail('full');
  player.energy -= cost;
  player.momentum = Math.min(MOMENTUM_MAX, player.momentum + 1);
  state.stats.cardsPlayed += 1;
  if (card.type === 'special') {
    playSpecial(state, card, events);
    if (!player.hand.some((row) => row.instanceId === card.instanceId)) {
      /* playSpecial removed it, except the bar path which returns the hand */
    }
    if (player.hand.some((row) => row.instanceId === card.instanceId)) {
      player.hand = player.hand.filter((row) => row.instanceId !== card.instanceId);
    }
  } else {
    player.hand = player.hand.filter((row) => row.instanceId !== card.instanceId);
    const stamped = enter(card);
    if (card.type === 'action') {
      const arrival = resolveArrival({
        card: stamped,
        ownField: [...player.field, stamped],
        enemyField: state.opponent.field,
        ownHp: player.hp,
        enemyHp: state.opponent.hp,
        maxHp: PLAYER_MAX,
        random: rngOf(state),
      });
      player.field = arrival.ownField;
      state.opponent.field = arrival.enemyField;
      if (arrival.ownHp !== player.hp) state.stats.healingDone += arrival.healing || 0;
      if (arrival.enemyHp !== state.opponent.hp) state.stats.damageDealt += arrival.damageToEnemy || 0;
      player.hp = arrival.ownHp;
      state.opponent.hp = arrival.enemyHp;
      record(events, state, 'play', { side: 'player', card, arrival: arrivalFacts(arrival) });
      if (!dead(state)) moveMoment(state, 'player', events, (table) => onArrive(table, card.instanceId));
    } else {
      player.field = [...player.field, stamped];
      record(events, state, 'play', { side: 'player', card });
    }
  }
  dead(state);
  return { ok: true };
}

function attack(state, attackerId, targetId, events) {
  const player = state.player;
  const attacker = player.field.find((row) => row.instanceId === attackerId);
  if (!attacker || attacker.type !== 'action') return fail('bad_card');
  if (!canAttack(attacker)) return fail(attacker.summoningSick ? 'sick' : 'spent');
  const targets = getValidTargets(player.field, state.opponent.field);
  let struck = null;
  let rolled = targetId;
  if (attacker.ability === 'blackout' && targetId !== 'face') {
    if (targets.length === 0) return fail('blocked');
    struck = pickBlackoutTarget(targets, rngOf(state));
    rolled = struck?.instanceId;
    if (targetId && targetId !== rolled) return fail('tamper');
  } else if (targetId === 'face') {
    if (targets.length > 0) return fail('blocked');
    if (!canSwingFace(attacker)) return fail('rush');
  } else {
    struck = targets.find((row) => row.instanceId === targetId);
    if (!struck) return fail('blocked');
  }

  if (targetId === 'face') {
    const trap = state.opponent.field.find((row) => row.type === 'trap');
    if (trap) {
      const amount = trap.amount || 3;
      player.hp = Math.max(0, player.hp - amount);
      state.stats.damageTaken += amount;
      state.opponent.field = state.opponent.field.filter((row) => row.instanceId !== trap.instanceId);
      const taxed = applyInterest(attacker, trap);
      player.field = player.field.map((row) => (
        row.instanceId === attacker.instanceId
          ? stampSwing(taxed.attack === row.attack ? row : { ...row, attack: taxed.attack })
          : row
      ));
      record(events, state, 'trap', {
        side: 'player', attacker, trap, damage: amount, taxed: attacker.attack - taxed.attack,
      });
    } else {
      const standing = state.opponent.hp;
      const dmg = effectiveAttack(attacker, player.field, { health: player.hp }) + (state.rule.damage || 0);
      state.opponent.hp = Math.max(0, state.opponent.hp - dmg);
      state.stats.damageDealt += dmg;
      player.field = player.field.map((row) => (
        row.instanceId === attacker.instanceId ? stampSwing(row) : row
      ));
      record(events, state, 'face', { side: 'player', attacker, dmg, killed: dmg >= standing });
      if (!dead(state)) moveMoment(state, 'player', events, (table) => onFace(table, attacker));
    }
    player.momentum = Math.min(MOMENTUM_MAX, player.momentum + 3);
  } else if (struck) {
    const hit = resolveCreatureHit(attacker, struck, player.field, state.rule.damage || 0, { health: player.hp });
    state.stats.damageDealt += hit.dmg;
    if (hit.survivor) {
      state.opponent.field = state.opponent.field.map((row) => (
        row.instanceId === struck.instanceId ? hit.survivor : row
      ));
    } else {
      state.opponent.field = state.opponent.field.filter((row) => row.instanceId !== struck.instanceId);
      state.opponent.hp = Math.max(0, state.opponent.hp - hit.overkill);
    }
    player.field = player.field.map((row) => (
      row.instanceId === attacker.instanceId ? stampSwing(row) : row
    ));
    record(events, state, 'hit', { side: 'player', attacker, target: struck, ...hitFacts(hit) });
    player.momentum = Math.min(MOMENTUM_MAX, player.momentum + 2);
    if (!dead(state)) moveMoment(state, 'player', events, (table) => onSwing(table, attacker, struck));
  }
  dead(state);
  return { ok: true, targetId: rolled };
}

function fail(reason) {
  return { ok: false, reason, state: null };
}

function accept(state, intent) {
  state.actions = [...state.actions, intent];
  return { ok: true, state };
}

/**
 * Apply one player intent. Does not mutate `state`.
 * Intents: mulligan `{t, toss}`, play `{t, i}`, attack `{t, a, g}`,
 * move `{t, i}` (a bear's own, for energy), rally `{t}`, end `{t}`, concede `{t}`.
 *
 * `events`, an array, is filled with what the intent did (see `record`). The
 * answer is the same with it and without it.
 */
export function applyHouseIntent(state, intent, events = null) {
  if (!state || state.phase === 'over') return fail('closed');
  if (!intent || typeof intent.t !== 'string') return fail('illegal');
  if (state.actions.length >= HOUSE_MAX_ACTIONS) return fail('long');
  const next = clone(state);
  if (next.phase === 'mulligan') {
    if (intent.t !== 'mulligan') return fail('out_of_turn');
    const toss = new Set(Array.isArray(intent.toss) ? intent.toss : []);
    const dealt = applyMulligan(next.player.hand, next.player.deck, toss, rngOf(next));
    next.player.hand = dealt.hand;
    next.player.deck = dealt.deck;
    next.phase = 'main';
    drawFor(next, 'player', events);
    if (next.phase !== 'over') next.phase = 'main';
    return accept(next, { t: 'mulligan', toss: [...toss] });
  }
  if (next.phase !== 'main') return fail('out_of_turn');
  if (intent.t === 'concede') {
    over(next, 'opponent');
    return accept(next, { t: 'concede' });
  }
  if (intent.t === 'rally') {
    if (next.player.momentum < MOMENTUM_MAX || !next.player.field.some((card) => card.type === 'action')) {
      return fail('illegal');
    }
    next.player.field = rallyField(next.player.field);
    next.player.momentum = 0;
    record(events, next, 'rally', { side: 'player' });
    return accept(next, { t: 'rally' });
  }
  if (intent.t === 'play') {
    const played = playCard(next, intent.i, events);
    if (!played.ok) return played;
    return accept(next, { t: 'play', i: intent.i });
  }
  if (intent.t === 'attack') {
    const swung = attack(next, intent.a, intent.g, events);
    if (!swung.ok) return swung;
    const logged = { t: 'attack', a: intent.a, g: swung.targetId || intent.g };
    return accept(next, logged);
  }
  if (intent.t === 'move') {
    if (!hasMoves(next.engine)) return fail('illegal');
    const pressed = moveMoment(next, 'player', events, (table) => doMove(table, intent.i));
    return pressed ? accept(next, { t: 'move', i: intent.i }) : fail('move');
  }
  if (intent.t === 'end') {
    moveMoment(next, 'player', events, onDusk);
    if (next.phase === 'over') return accept(next, { t: 'end' });
    const tip = tabTip(next.player.field);
    if (tip && next.player.hp < PLAYER_MAX) {
      const gained = Math.min(tip, PLAYER_MAX - next.player.hp);
      next.player.hp = Math.min(PLAYER_MAX, next.player.hp + tip);
      next.stats.healingDone += gained;
      record(events, next, 'tip', { side: 'player', healed: gained });
    }
    next.player.field = readyCreatures(next.player.field);
    record(events, next, 'end', { side: 'player' });
    if (!dead(next)) runOpponent(next, events);
    if (next.phase !== 'over') beginPlayerTurn(next, events);
    return accept(next, { t: 'end' });
  }
  return fail('illegal');
}

/** Replay a log from the deal. The first illegal intent rejects the rest. */
export function replayHouseFight(setup, actions) {
  let state = createHouseFight(setup);
  const list = Array.isArray(actions) ? actions : [];
  if (list.length > HOUSE_MAX_ACTIONS) return { ok: false, reason: 'long', state, hash: houseHash(state) };
  for (let i = 0; i < list.length; i += 1) {
    const step = applyHouseIntent(state, list[i]);
    if (!step.ok) return { ok: false, reason: step.reason, at: i, state, hash: houseHash(state) };
    state = step.state;
  }
  return {
    ok: true,
    state,
    hash: houseHash(state),
    winner: state.winner,
    won: state.winner === 'player',
  };
}

/**
 * The log of a fight the player walks out of: what was played so far and a
 * concede, which is how the Concede button leaves one. The server replays it
 * as a loss, so its streak and its losses move with the local record's (a
 * ticket that was only closed left the streak that prices the next win
 * standing). Before the first intent the engine wants the mulligan, so a fight
 * walked out of at once gets the plain keep first.
 */
export function walkAwayLog(actions) {
  const played = Array.isArray(actions) && actions.length > 0 ? actions : [{ t: 'mulligan', toss: [] }];
  return [...played, { t: 'concede' }];
}

function publicSeat(seat, hand) {
  const card = (row) => ({
    i: row.instanceId,
    id: row.id,
    hp: row.currentHp,
    atk: row.attack,
    sick: row.summoningSick === true,
    spent: row.hasAttacked === true,
    stealth: row.stealthActive === true,
  });
  return {
    hp: seat.hp,
    energy: seat.energy || 0,
    hand: hand ? seat.hand.map((row) => row.instanceId) : seat.hand?.length || 0,
    deck: seat.deck.length,
    field: seat.field.map(card),
  };
}

export function houseHash(state) {
  return hashString(JSON.stringify({
    rng: state.rng,
    turn: state.turn,
    phase: state.phase,
    winner: state.winner,
    player: publicSeat(state.player, true),
    opponent: publicSeat(state.opponent, false),
    stats: state.stats,
  }));
}

/** Coins and XP the server pays for a finished replay. Streak is the server's. */
export function housePayout(won, streakAfter) {
  return {
    coins: battleCoins(Boolean(won), won ? streakAfter : 0),
    xp: won ? HOUSE_BATTLE_XP.win : HOUSE_BATTLE_XP.loss,
  };
}

export function canonicalActions(actions) {
  return JSON.stringify(actions || []);
}

export function actionProofHash(actions) {
  return hashString(canonicalActions(actions));
}
