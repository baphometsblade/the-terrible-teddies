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
  applyInterest, barFieldFx, commitBarSpecial, energyAfterCut, payTab, playPlainSpecial, pourExtra, tabTip,
} from './barService.js';
import { fatigueForEmptyDraw } from './fatigue.js';
import { bossMends, houseRuleById, BOSS_CARD, BOSS_HEAL } from './houseRules.js';
import { battleCoins } from './battleCoins.js';
import { planAttackTarget, planOpponentPlays, orderAttackers } from '../utils/opponentMind.js';
import {
  MAX_FIELD_SIZE, MAX_HAND_SIZE, MOMENTUM_MAX, openerFirst, playerEnergyForTurn,
} from '../components/GameBoard/turn.js';
import { capSwings, difficultyProfile, engineVersion, fatigueDue, HOUSE_ENGINE_VERSION } from './houseEngine.js';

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

// Presentation only. The hash never reads these, and applyHouseIntent never
// asks for them: the verifier still sees the same state it always did.
function emit(trace, event) {
  if (trace) trace.push(event);
}

function snap(card) {
  return card ? { ...card } : null;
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
 * Deal a fight. `playerCards` and `opponentCards` are catalog rows in the
 * committed order, before this seed shuffles them. `nightly` is the
 * modifier (`extraEnergy`, `fatigueFromTurn`, `startingHealth`,
 * `opponentAttack`) or null.
 */
export function createHouseFight({
  seed,
  playerCards,
  opponentCards,
  difficulty = 'normal',
  ruleId = 'standard',
  nightly = null,
  engine = HOUSE_ENGINE_VERSION,
}) {
  const rule = houseRuleById(ruleId);
  const version = engineVersion(engine);
  const named = difficulty === 'easy' || difficulty === 'normal' || difficulty === 'hard';
  const diffName = named ? difficulty : 'normal';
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
  const players = (playerCards || []).map(stampPlayer);
  let foes = (opponentCards || []).map((card, index) => stampOpponent(card, index, mods));
  state.player.deck = shuffleWith(players, rngOf(state));
  foes = shuffleWith(foes, rngOf(state));
  if (state.rule.boss) {
    const boss = stampOpponent(BOSS_CARD, 0, { ...mods, boss: true, attackMod: 0, defenseMod: 0, attackBump: 0 });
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
  return state;
}

function drawFor(state, side, trace) {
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
    emit(trace, { kind: 'fatigue', side, amount: dealt });
  }
  if (dead(state)) return;
  if (side !== 'player') return;
  if (seat.deck.length > 0 && seat.hand.length >= MAX_HAND_SIZE) {
    emit(trace, { kind: 'skipDraw', side });
  } else if (seat.deck.length > 0 && seat.hand.length < MAX_HAND_SIZE) {
    const drawn = seat.deck[0];
    seat.hand = [...seat.hand, drawn];
    seat.deck = seat.deck.slice(1);
    emit(trace, { kind: 'draw', side, card: snap(drawn) });
  }
  seat.field = seat.field.map((card) => ({ ...card, stealthActive: false }));
}

function beginPlayerTurn(state, trace) {
  const due = state.player.tab;
  state.player.tab = 0;
  if (due) {
    const before = state.player.hp;
    state.player.hp = payTab(state.player.hp, due).health;
    emit(trace, { kind: 'playerTabDue', paid: before - state.player.hp, due });
  }
  if (dead(state)) return;
  state.turn += 1;
  if (state.turn > HOUSE_MAX_TURNS) {
    over(state, 'opponent');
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
  drawFor(state, 'player', trace);
  if (state.phase !== 'over') state.phase = 'main';
}

function opponentEnergy(state) {
  const base = difficultyProfile(state.engine, state.difficulty).energy;
  const night = state.turn === 1 ? (state.nightly?.extraEnergy || 0) : 0;
  return energyAfterCut(base + state.rule.energy + night, state.opponent.cut);
}

function runOpponent(state, trace) {
  const foe = state.opponent;
  foe.field = foe.field.map((card) => ({ ...card, stealthActive: false }));
  drawFor(state, 'opponent', trace);
  if (state.phase === 'over') return;
  if (state.rule.boss && bossMends(foe.field)) {
    const room = Math.max(0, foe.maxHp - foe.hp);
    const healed = Math.min(BOSS_HEAL, room);
    if (healed > 0) {
      foe.hp = Math.min(foe.maxHp, foe.hp + healed);
      emit(trace, { kind: 'bossMend', healed });
    }
  }
  const bill = payTab(foe.hp, foe.tab);
  const owed = foe.tab;
  foe.tab = 0;
  foe.hp = bill.health;
  if (owed) emit(trace, { kind: 'oppTab', paid: bill.paid ?? owed });
  if (dead(state)) return;

  const energy = opponentEnergy(state);
  foe.cut = 0;
  const { plays, remainingDeck } = planOpponentPlays({
    difficulty: state.difficulty,
    deck: foe.deck,
    field: foe.field,
    energy,
    maxField: MAX_FIELD_SIZE,
    enemyField: readyCreatures(state.player.field),
    ownHp: foe.hp,
    maxHp: foe.maxHp,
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
    emit(trace, { kind: 'play', side: 'opponent', card: snap(card) });
    emit(trace, {
      kind: 'special',
      side: 'opponent',
      card: snap(card),
      log: committed.log,
      healed: committed.healed || 0,
      drawn: committed.drawn || 0,
      buff: committed.buff || 0,
      topped: committed.topped || 0,
      fieldFx: barFieldFx(side.field, committed.field),
    });
    side = {
      ...side,
      health: committed.health,
      field: committed.field,
      deck: committed.deck,
    };
    if (committed.energyCut) state.player.cut += committed.energyCut;
    if (committed.due) foe.tab += committed.due;
  }
  let wavePlayer = readyCreatures(state.player.field);
  let waveOpp = [...side.field];
  let wavePlayerHp = state.player.hp;
  let waveOppHp = side.health;
  for (const raw of bodies) {
    const card = enter(raw);
    if (card.type !== 'action') {
      // A trap goes face down on the table. A special whose effect nothing
      // resolves is spent here instead: it must never sit among the creatures,
      // where it would be a target nobody can kill.
      if (card.type === 'trap') {
        waveOpp = [...waveOpp, card];
        emit(trace, { kind: 'play', side: 'opponent', card: snap(card) });
      }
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
    emit(trace, { kind: 'play', side: 'opponent', card: snap(card) });
    if (arrival.logs?.length) {
      emit(trace, {
        kind: 'arrival',
        side: 'opponent',
        logs: [...arrival.logs],
        damage: arrival.damageToEnemy || 0,
        healing: arrival.healing || 0,
      });
    }
  }
  foe.hp = waveOppHp;
  foe.field = waveOpp;
  foe.deck = side.deck;
  state.player.field = wavePlayer;
  state.player.hp = wavePlayerHp;
  if (dead(state)) return;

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
        emit(trace, { kind: 'hold', attacker: snap(card) });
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
      emit(trace, {
        kind: 'hit',
        side: 'opponent',
        attacker: snap(card),
        target: snap(target),
        dmg: hit.dmg,
        overkill: hit.overkill || 0,
        survivor: snap(hit.survivor),
      });
      continue;
    }
    if (!canSwingFace(card)) continue;
    if (card.ability === 'hungover') hungoverSwung.push(card.instanceId);
    const trap = live.find((row) => row.type === 'trap');
    if (trap) {
      const amount = trap.amount || 3;
      trapDamage += amount;
      live = live.filter((row) => row.instanceId !== trap.instanceId);
      const taxed = applyInterest(card, trap);
      if (taxed.attack !== card.attack) interestHits.set(card.instanceId, taxed.attack);
      emit(trace, {
        kind: 'trap',
        side: 'opponent',
        trap: snap(trap),
        attacker: snap(card),
        damage: amount,
        interest: taxed.attack !== card.attack ? (trap.interest || 0) : 0,
      });
    } else {
      const remaining = Math.max(0, state.player.hp - faceDamage);
      const dmg = effectiveAttack(card, aura, { health: foe.hp }) + (state.rule.damage || 0);
      faceDamage += dmg;
      emit(trace, {
        kind: 'face',
        side: 'opponent',
        attacker: snap(card),
        dmg,
        killed: remaining > 0 && dmg >= remaining,
      });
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
  const tip = tabTip(foe.field);
  if (tip) {
    foe.hp = Math.min(foe.maxHp, foe.hp + tip);
    emit(trace, { kind: 'oppTabTip', tip });
  }
  dead(state);
}

function playSpecial(state, card, trace) {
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
    const beforeField = player.field;
    player.hp = bar.health;
    player.field = bar.field;
    player.deck = bar.deck;
    player.hand = bar.hand;
    state.stats.healingDone += bar.healed || 0;
    if (bar.energyCut) state.opponent.cut += bar.energyCut;
    if (bar.due) player.tab += bar.due;
    emit(trace, {
      kind: 'special',
      side: 'player',
      card: snap(card),
      log: bar.log,
      healed: bar.healed || 0,
      drawn: bar.drawn || 0,
      buff: bar.buff || 0,
      topped: bar.topped || 0,
      energyCut: bar.energyCut || 0,
      due: bar.due || 0,
      fieldFx: barFieldFx(beforeField, bar.field),
    });
    return;
  }
  if (card.effect === 'heal') {
    const amount = (card.amount || 0) + pourExtra(player.field);
    const healed = Math.min(PLAYER_MAX, player.hp + amount) - player.hp;
    player.hp = Math.min(PLAYER_MAX, player.hp + amount);
    state.stats.healingDone += Math.max(0, healed);
    emit(trace, { kind: 'special', side: 'player', card: snap(card), effect: 'heal', healed });
  } else if (card.effect === 'draw') {
    const room = Math.max(0, MAX_HAND_SIZE - hand.length);
    const n = Math.min(card.amount || 0, player.deck.length, room);
    player.hand = [...hand, ...player.deck.slice(0, n)];
    player.deck = player.deck.slice(n);
    emit(trace, { kind: 'special', side: 'player', card: snap(card), effect: 'draw', drawn: n });
  } else if (card.effect === 'buff') {
    player.hand = hand;
    const squad = player.field.filter((row) => row.type === 'action');
    player.field = player.field.map((row) => ({ ...row, attack: row.attack + (card.amount || 0) }));
    emit(trace, {
      kind: 'special',
      side: 'player',
      card: snap(card),
      effect: 'buff',
      buff: card.amount || 0,
      squad: squad.map((row) => row.instanceId),
    });
  } else {
    player.hand = hand;
  }
}

function playCard(state, instanceId, trace) {
  const player = state.player;
  const card = player.hand.find((row) => row.instanceId === instanceId);
  if (!card) return fail('bad_card');
  const cost = effectiveCost(card, player.field);
  if (player.energy < cost) return fail('energy');
  if (card.type !== 'special' && player.field.length >= MAX_FIELD_SIZE) return fail('full');
  player.energy -= cost;
  player.momentum = Math.min(MOMENTUM_MAX, player.momentum + 1);
  state.stats.cardsPlayed += 1;
  emit(trace, { kind: 'play', side: 'player', card: snap(card) });
  if (card.type === 'special') {
    playSpecial(state, card, trace);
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
      if (arrival.logs?.length) {
        emit(trace, {
          kind: 'arrival',
          side: 'player',
          logs: [...arrival.logs],
          damage: arrival.damageToEnemy || 0,
          healing: arrival.healing || 0,
        });
      }
    } else {
      player.field = [...player.field, stamped];
    }
  }
  dead(state);
  return { ok: true };
}

function attack(state, attackerId, targetId, trace) {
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
      emit(trace, {
        kind: 'trap',
        side: 'player',
        trap: snap(trap),
        attacker: snap(attacker),
        damage: amount,
        interest: taxed.attack !== attacker.attack ? (trap.interest || 0) : 0,
      });
    } else {
      const hpBefore = state.opponent.hp;
      const dmg = effectiveAttack(attacker, player.field, { health: player.hp }) + (state.rule.damage || 0);
      state.opponent.hp = Math.max(0, state.opponent.hp - dmg);
      state.stats.damageDealt += dmg;
      player.field = player.field.map((row) => (
        row.instanceId === attacker.instanceId ? stampSwing(row) : row
      ));
      emit(trace, {
        kind: 'face',
        side: 'player',
        attacker: snap(attacker),
        dmg,
        killed: dmg >= hpBefore,
      });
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
    player.momentum = Math.min(MOMENTUM_MAX, player.momentum + 2);
    emit(trace, {
      kind: 'hit',
      side: 'player',
      attacker: snap(attacker),
      target: snap(struck),
      dmg: hit.dmg,
      overkill: hit.overkill || 0,
      survivor: snap(hit.survivor),
    });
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
 * rally `{t}`, end `{t}`, concede `{t}`.
 *
 * `trace`, when given, collects presentation events. The returned state and
 * the hash stay the same either way: the verifier never passes a trace.
 */
function stepHouseIntent(state, intent, trace) {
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
    drawFor(next, 'player', trace);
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
    emit(trace, {
      kind: 'rally',
      ids: next.player.field.filter((card) => card.type === 'action').map((card) => card.instanceId),
    });
    return accept(next, { t: 'rally' });
  }
  if (intent.t === 'play') {
    const played = playCard(next, intent.i, trace);
    if (!played.ok) return played;
    return accept(next, { t: 'play', i: intent.i });
  }
  if (intent.t === 'attack') {
    const swung = attack(next, intent.a, intent.g, trace);
    if (!swung.ok) return swung;
    const logged = { t: 'attack', a: intent.a, g: swung.targetId || intent.g };
    return accept(next, logged);
  }
  if (intent.t === 'end') {
    const tip = tabTip(next.player.field);
    if (tip && next.player.hp < PLAYER_MAX) {
      const gained = Math.min(tip, PLAYER_MAX - next.player.hp);
      next.player.hp = Math.min(PLAYER_MAX, next.player.hp + tip);
      next.stats.healingDone += gained;
      emit(trace, { kind: 'playerTabHeal', gained });
    }
    next.player.field = readyCreatures(next.player.field);
    emit(trace, { kind: 'opponentTurn' });
    if (!dead(next)) runOpponent(next, trace);
    emit(trace, { kind: 'playerTurn' });
    if (next.phase !== 'over') beginPlayerTurn(next, trace);
    return accept(next, { t: 'end' });
  }
  return fail('illegal');
}

export function applyHouseIntent(state, intent) {
  return stepHouseIntent(state, intent, null);
}

/** Same step as `applyHouseIntent`, plus the events the board draws and logs. */
export function traceHouseIntent(state, intent) {
  const events = [];
  const step = stepHouseIntent(state, intent, events);
  return { ...step, events };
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
