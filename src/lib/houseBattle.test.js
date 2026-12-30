import { describe, expect, it } from 'vitest';
import { BATTLE_XP } from '@/stores/gameStore';
import { battleCoins } from '@/lib/battleCoins';
import { DIFFICULTY_CONFIG } from '@/data/opponentRoster';
import { COMBAT_CATALOG } from '@/lib/combat/catalog';
import { CARD_RARITY } from '@/data/cardRarity';
import { fightPool, rollOpponentIds } from '@/lib/houseDeal';
import { difficultyProfile, HOUSE_ENGINE_VERSION } from '@/lib/houseEngine';
import { MODIFIERS } from '@/lib/dailyFight';
import { houseRuleById } from '@/lib/houseRules';
import { playerEnergyForTurn } from '@/components/GameBoard/turn';
import {
  HOUSE_BATTLE_XP, applyHouseIntent, createHouseFight, houseHash, housePayout, replayHouseFight, walkAwayLog,
} from '@/lib/houseBattle';

const body = (id, attack, defense, ability = 'none', cost = 1) => ({
  id, name: `Card ${id}`, attack, defense, type: 'action', cost, ability, rarity: 'common',
});

function setup(seed = 7) {
  return {
    seed,
    difficulty: 'normal',
    ruleId: 'standard',
    playerCards: [body('a', 6, 6, 'rush'), body('b', 6, 6, 'rush'), body('c', 4, 6), body('d', 4, 6), body('e', 4, 6)],
    opponentCards: [body(1, 1, 1), body(2, 1, 1), body(3, 1, 1), body(4, 1, 1)],
  };
}

describe('house fight replay', () => {
  it('deals the same table from the same seed', () => {
    const a = createHouseFight(setup());
    const b = createHouseFight(setup());
    expect(houseHash(a)).toBe(houseHash(b));
    expect(a.player.hand).toHaveLength(5);
    expect(a.opponent.field).toHaveLength(1);
    expect(a.opponent.field[0].summoningSick).toBe(true);
  });

  it('changes the deal when the seed changes', () => {
    const a = createHouseFight(setup(1));
    const b = createHouseFight(setup(2));
    const order = (fight) => fight.player.deck.concat(fight.player.hand).map((card) => card.instanceId).join();
    expect(order(a)).not.toBe(order(b));
  });

  it('replays a log to the same hash as stepping it', () => {
    let state = createHouseFight(setup());
    const actions = [];
    const mulligan = applyHouseIntent(state, { t: 'mulligan', toss: [] });
    state = mulligan.state;
    actions.push({ t: 'mulligan', toss: [] });
    const card = state.player.hand.find((row) => row.ability === 'rush');
    const played = applyHouseIntent(state, { t: 'play', i: card.instanceId });
    state = played.state;
    actions.push({ t: 'play', i: card.instanceId });
    const ended = applyHouseIntent(state, { t: 'end' });
    actions.push({ t: 'end' });
    const replay = replayHouseFight(setup(), actions);
    expect(replay.ok).toBe(true);
    expect(replay.hash).toBe(houseHash(ended.state));
  });

  // The board keeps a list of what happened and the replay on the server does
  // not, so the two have to land on the same hash (houseBattle.events.test.js
  // holds whole fights to it; these are the moves a script rarely makes).
  const told = (state, intent) => {
    const events = [];
    const step = applyHouseIntent(state, intent, events);
    expect(step.ok).toBe(true);
    expect(houseHash(step.state)).toBe(houseHash(applyHouseIntent(state, intent).state));
    return events;
  };

  it('writes down a keep, a play and a whole round without moving the hash', () => {
    let state = createHouseFight(setup());
    expect(told(state, { t: 'mulligan', toss: [] }).some((event) => event.kind === 'draw' || event.kind === 'fatigue')).toBe(true);
    state = applyHouseIntent(state, { t: 'mulligan', toss: [] }).state;
    const card = state.player.hand.find((row) => row.ability === 'rush');
    const play = { t: 'play', i: card.instanceId };
    expect(told(state, play).some((event) => event.kind === 'play' && event.side === 'player')).toBe(true);
    state = applyHouseIntent(state, play).state;
    expect(told(state, { t: 'end' }).some((event) => event.kind === 'foe-turn')).toBe(true);
  });

  it('writes down a bar special and a finishing swing without moving the hash', () => {
    const kept = applyHouseIntent(createHouseFight(setup()), { t: 'mulligan', toss: [] }).state;
    const special = (id, effect) => ({
      id, name: id, attack: 0, defense: 0, type: 'special', cost: 1, ability: 'none', effect, amount: 2, rarity: 'uncommon', instanceId: `${id}-hash`,
    });
    const seat = (player, opponent = {}) => ({
      ...kept, player: { ...kept.player, energy: 10, ...player }, opponent: { ...kept.opponent, ...opponent },
    });
    const cut = told(seat({ hand: [special('cut', 'cutOff')] }), { t: 'play', i: 'cut-hash' });
    expect(cut.find((event) => event.kind === 'special')?.result.energyCut).toBe(2);

    const hurt = { ...body('hurt', 2, 4), instanceId: 'hurt-hash', currentHp: 1, summoningSick: false };
    const top = told(seat({ hp: 28, hand: [special('top', 'topUp')], field: [hurt] }), { t: 'play', i: 'top-hash' });
    expect(top.find((event) => event.kind === 'special')?.table.playerField[0].currentHp).toBe(3);

    const finisher = { ...body('finisher', 8, 8, 'rush'), instanceId: 'finisher-hash', summoningSick: false, currentHp: 8 };
    const swing = told(seat({ field: [finisher] }, { field: [], hp: 4 }), { t: 'attack', a: 'finisher-hash', g: 'face' });
    expect(swing.find((event) => event.kind === 'face')?.killed).toBe(true);
  });

  it('draws from a full hand, because playing the draw card frees the slot', () => {
    let state = createHouseFight({
      ...setup(),
      playerCards: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((id) => body(id, 2, 2)),
    });
    state = applyHouseIntent(state, { t: 'mulligan', toss: [] }).state;
    const draw = {
      id: 41, name: 'Honey on the Rocks', attack: 0, defense: 0, type: 'special',
      cost: 1, ability: 'none', effect: 'draw', amount: 2, rarity: 'common',
      instanceId: 'draw-full',
    };
    const held = state.player.hand[0];
    state.player.hand = [draw, ...Array.from({ length: 9 }, (_, i) => ({ ...held, instanceId: `held-${i}` }))];
    state.player.energy = 10;
    const deckBefore = state.player.deck.length;
    expect(deckBefore).toBeGreaterThan(0);
    const played = applyHouseIntent(state, { t: 'play', i: draw.instanceId });
    expect(played.ok).toBe(true);
    expect(played.state.player.deck.length).toBe(deckBefore - 1);
    expect(played.state.player.hand).toHaveLength(10);
  });

  // Up to version 3 the bears behind it swung at a player already down. From
  // version 4 a wave is over when the fight is.
  it.each([[3, 2], [4, 1]])('marks only the face swing that drops the player as lethal, on version %i', (engine, swings) => {
    let state = createHouseFight({ ...setup(9), difficulty: 'normal', engine });
    state = applyHouseIntent(state, { t: 'mulligan', toss: [] }).state;
    state.player.hp = 3;
    state.player.field = [];
    state.opponent.field = [
      { ...body(1, 4, 4), instanceId: 'swing-a', summoningSick: false, currentHp: 4 },
      { ...body(2, 4, 4), instanceId: 'swing-b', summoningSick: false, currentHp: 4 },
    ];
    const faces = told(state, { t: 'end' }).filter((event) => event.kind === 'face' && event.side === 'opponent');
    expect(faces).toHaveLength(swings);
    expect(faces[0].killed).toBe(true);
    expect(faces.slice(1).every((event) => event.killed === false)).toBe(true);
  });

  it('leaves the state it was given alone, down to the cards in it', () => {
    const start = createHouseFight(setup());
    const before = JSON.stringify(start);
    const { state } = applyHouseIntent(start, { t: 'mulligan', toss: [] });
    state.player.hand.forEach((card) => { card.defense = -99; });
    state.opponent.field.forEach((card) => { card.defense = -99; });
    expect(JSON.stringify(start)).toBe(before);
  });

  it('rejects a card that was not in the hand', () => {
    let state = createHouseFight(setup());
    state = applyHouseIntent(state, { t: 'mulligan', toss: [] }).state;
    const step = applyHouseIntent(state, { t: 'play', i: 'p-nope-0' });
    expect(step.ok).toBe(false);
    expect(step.reason).toBe('bad_card');
  });

  it('rejects a second use of a spent ticket log that inserts an extra attack', () => {
    let state = createHouseFight(setup());
    state = applyHouseIntent(state, { t: 'mulligan', toss: [] }).state;
    const card = state.player.hand.find((row) => row.ability === 'rush');
    state = applyHouseIntent(state, { t: 'play', i: card.instanceId }).state;
    const honest = state.actions;
    const forged = [...honest, { t: 'attack', a: 'p-nope-0', g: 'face' }];
    const replay = replayHouseFight(setup(), forged);
    expect(replay.ok).toBe(false);
  });

  it('counts a concede as a loss and a killed opponent as a win', () => {
    const conceded = replayHouseFight(setup(), [{ t: 'mulligan', toss: [] }, { t: 'concede' }]);
    expect(conceded.ok).toBe(true);
    expect(conceded.won).toBe(false);
    expect(conceded.winner).toBe('opponent');

    let state = createHouseFight(setup(11));
    const actions = [{ t: 'mulligan', toss: [] }];
    state = applyHouseIntent(state, actions[0]).state;
    for (let guard = 0; guard < 40 && state.winner !== 'player'; guard += 1) {
      const rush = state.player.hand.find((row) => row.ability === 'rush' && state.player.energy >= row.cost);
      if (rush && state.player.field.length < 3) {
        const played = applyHouseIntent(state, { t: 'play', i: rush.instanceId });
        if (played.ok) {
          state = played.state;
          actions.push({ t: 'play', i: rush.instanceId });
          continue;
        }
      }
      const ready = state.player.field.find((row) => row.type === 'action' && !row.hasAttacked && !row.summoningSick);
      if (ready) {
        const foes = state.opponent.field.filter((row) => row.type === 'action');
        const g = foes[0]?.instanceId || 'face';
        const swung = applyHouseIntent(state, { t: 'attack', a: ready.instanceId, g });
        if (swung.ok) {
          state = swung.state;
          actions.push(state.actions[state.actions.length - 1]);
          continue;
        }
      }
      const ended = applyHouseIntent(state, { t: 'end' });
      if (!ended.ok) break;
      state = ended.state;
      actions.push({ t: 'end' });
    }
    expect(state.winner).toBe('player');
    const replay = replayHouseFight(setup(11), actions);
    expect(replay.ok).toBe(true);
    expect(replay.won).toBe(true);
    const tampered = actions.map((action, index) => (
      index === actions.length - 1 ? { t: 'concede' } : action
    ));
    expect(replayHouseFight(setup(11), tampered).won).toBe(false);
  });

  it('pays the same coins and XP the board pays, before a doubler or a night', () => {
    expect(HOUSE_BATTLE_XP).toEqual(BATTLE_XP);
    expect(housePayout(true, 3)).toEqual({ coins: battleCoins(true, 3), xp: BATTLE_XP.win });
    expect(housePayout(false, 3)).toEqual({ coins: battleCoins(false, 0), xp: BATTLE_XP.loss });
  });

  it('keeps a boss out of the difficulty mods and still deals Donna', () => {
    const fight = createHouseFight({ ...setup(3), ruleId: 'boss' });
    expect(fight.opponent.field[0].id).toBe(109);
    expect(fight.opponent.field[0].attack).toBe(3);
    expect(fight.rule.boss).toBe(true);
  });
});

// Chuck's table holds only creatures and traps (CLAUDE.md, Battle System): his
// plain specials are spent on the spot and his opener is a creature, so none
// sits among his bears as a target with no health that nothing can clear. The
// board's own deal and turn keep the rule; the fight dealt by the server plays
// the same one, or a signed-in player met a different Chuck.
describe('Chuck\'s table in a dealt fight', () => {
  const special = (id, effect, amount = 5, cost = 1) => ({
    id, name: `Special ${id}`, type: 'special', effect, amount, cost, attack: 0, defense: 0,
    ability: 'none', rarity: 'common',
  });
  const crew = () => [
    special(40, 'heal'), special(41, 'draw'), special(42, 'buff', 2), body(43, 2, 3), body(44, 3, 3),
    body(45, 2, 2), body(46, 1, 4), body(47, 2, 2),
    // An effect nothing resolves: spent where it is played, never seated.
    special(48, 'mystery'),
  ];
  const fight = (seed, opponentCards = crew()) => ({ ...setup(seed), opponentCards });

  it('opens on a creature whatever the shuffle puts first', () => {
    const openers = new Set();
    for (let seed = 1; seed <= 40; seed += 1) {
      const dealt = createHouseFight(fight(seed));
      expect(dealt.opponent.field).toHaveLength(1);
      expect(dealt.opponent.field[0].type, `seed ${seed}`).toBe('action');
      expect(dealt.opponent.field[0].summoningSick).toBe(true);
      // The opener is taken from the deck, not copied: the nine cards are all there.
      expect(dealt.opponent.deck.length + 1).toBe(9);
      openers.add(dealt.opponent.field[0].id);
    }
    // And it is still the shuffle that chooses among the creatures.
    expect(openers.size).toBeGreaterThan(1);
  });

  it('opens on an empty table for a deck of nothing but specials, and keeps the whole deck to draw', () => {
    const specials = [special(40, 'heal'), special(41, 'draw'), special(42, 'buff', 2)];
    const dealt = createHouseFight(fight(3, specials));
    expect(dealt.opponent.field).toEqual([]);
    expect(dealt.opponent.deck).toHaveLength(3);
  });

  it('never seats a special among his creatures, from the deal to the last turn', () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      let state = createHouseFight(fight(seed));
      state = applyHouseIntent(state, { t: 'mulligan', toss: [] }).state;
      for (let turn = 0; turn < 30 && state.phase !== 'over'; turn += 1) {
        const ended = applyHouseIntent(state, { t: 'end' });
        if (!ended.ok) break;
        state = ended.state;
        const kinds = state.opponent.field.map((card) => card.type);
        expect(kinds.every((kind) => kind === 'action' || kind === 'trap'), `seed ${seed} turn ${turn}: ${kinds}`).toBe(true);
      }
    }
  });

  it('settles his heal on his own health, and spends it', () => {
    // A crew of one heal and creatures that cannot reach the player, a fight
    // he has been hurt in: the heal that is played puts health back.
    let healed = 0;
    for (let seed = 1; seed <= 30 && !healed; seed += 1) {
      let state = createHouseFight(fight(seed, [special(40, 'heal', 6, 0), body(43, 1, 1), body(44, 1, 1), body(45, 1, 1)]));
      state = applyHouseIntent(state, { t: 'mulligan', toss: [] }).state;
      state.opponent.hp = 10;
      const before = state.opponent.hp;
      for (let turn = 0; turn < 6 && state.phase !== 'over' && !healed; turn += 1) {
        state = applyHouseIntent(state, { t: 'end' }).state;
        if (state.opponent.hp > before) healed = state.opponent.hp - before;
        expect(state.opponent.field.some((card) => card.type === 'special')).toBe(false);
      }
    }
    expect(healed).toBeGreaterThan(0);
  });

  it('is the same fight on the server: a replay of the honest log agrees with the board\'s own steps', () => {
    for (let seed = 1; seed <= 6; seed += 1) {
      let state = createHouseFight(fight(seed));
      const actions = [{ t: 'mulligan', toss: [] }];
      state = applyHouseIntent(state, actions[0]).state;
      for (let turn = 0; turn < 8 && state.phase !== 'over'; turn += 1) {
        const ended = applyHouseIntent(state, { t: 'end' });
        if (!ended.ok) break;
        state = ended.state;
        actions.push({ t: 'end' });
      }
      const replay = replayHouseFight(fight(seed), actions);
      expect(replay.ok, `seed ${seed}`).toBe(true);
      expect(replay.hash).toBe(houseHash(state));
    }
  });
});

// The energy a turn grants has one source (turn.js): the rail shows its result
// as the maximum beside the energy left, and the board's own deal reads it. A
// second copy in this engine is how the rail once said "4/3" on a turn that
// had dealt 4, so the dealt fight is held to the same number turn by turn, on
// a plain night, with the rule that adds energy, and under a night that does.
describe('the energy a dealt fight grants', () => {
  const night = MODIFIERS.find((row) => row.extraEnergy > 0);
  const cases = [
    ['a plain night', { ruleId: 'standard' }, undefined],
    ['the rule that adds energy', { ruleId: 'openBar' }, undefined],
    ['a night with an opening bonus', { ruleId: 'standard', nightly: night }, night],
    ['both together', { ruleId: 'openBar', nightly: night }, night],
  ];
  it('has a night with an opening bonus to test with', () => {
    expect(night?.extraEnergy).toBeGreaterThan(0);
  });
  it.each(cases)('is the shared number on every turn: %s', (_name, over, modifier) => {
    const rule = houseRuleById(over.ruleId);
    let state = createHouseFight({ ...setup(5), ...over });
    expect(state.player.energy).toBe(playerEnergyForTurn(1, { modifier, rule }));
    state = applyHouseIntent(state, { t: 'mulligan', toss: [] }).state;
    for (let turn = 2; turn <= 14 && state.phase !== 'over'; turn += 1) {
      const ended = applyHouseIntent(state, { t: 'end' });
      if (!ended.ok) break;
      state = ended.state;
      if (state.phase === 'over') break;
      expect(state.player.energy, `turn ${state.turn}`).toBe(playerEnergyForTurn(state.turn, { modifier, rule }));
    }
  });
});

// The card: "After it attacks, it cannot attack on its next turn." The end of
// the player's turn readies his field, and Chuck's turn used to ready it again,
// which woke the bear before the turn it had to sit out.
describe('a Hungover bear in a dealt fight', () => {
  const deal = (engine) => createHouseFight({
    ...setup(3),
    engine,
    playerCards: Array.from({ length: 10 }, (_, i) => body(`h${i}`, 1, 30, 'hungover')),
    // Walls that cost more than he will ever have, so nothing else happens.
    opponentCards: Array.from({ length: 8 }, (_, i) => body(i + 1, 1, 90, 'none', 9)),
  });
  const swingsOf = (engine) => {
    let state = applyHouseIntent(deal(engine), { t: 'mulligan', toss: [] }).state;
    const bear = state.player.hand[0].instanceId;
    state = applyHouseIntent(state, { t: 'play', i: bear }).state;
    const swings = {};
    while (state.turn < 6) {
      state = applyHouseIntent(state, { t: 'end' }).state;
      const swing = applyHouseIntent(state, { t: 'attack', a: bear, g: state.opponent.field[0].instanceId });
      swings[state.turn] = swing.ok;
      if (swing.ok) state = swing.state;
    }
    return swings;
  };

  it('sits out the turn after it swings', () => {
    expect(swingsOf(3)).toEqual({ 2: true, 3: false, 4: true, 5: false, 6: true });
  });

  it('still swings every turn in a fight locked before version 3', () => {
    const everyTurn = { 2: true, 3: true, 4: true, 5: true, 6: true };
    expect(swingsOf(1)).toEqual(everyTurn);
    expect(swingsOf(2)).toEqual(everyTurn);
  });
});

describe('walking away from a dealt fight', () => {
  it('is a loss on replay, from the first intent to the last', () => {
    // Walked out of at once: the engine wants the mulligan before anything.
    const early = replayHouseFight(setup(), walkAwayLog([]));
    expect(early).toMatchObject({ ok: true, won: false, winner: 'opponent' });
    expect(walkAwayLog([])).toEqual([{ t: 'mulligan', toss: [] }, { t: 'concede' }]);

    // Walked out of mid-fight: what was played stays in the log.
    let state = createHouseFight(setup());
    const played = [{ t: 'mulligan', toss: [] }];
    state = applyHouseIntent(state, played[0]).state;
    const rush = state.player.hand.find((row) => row.ability === 'rush');
    played.push({ t: 'play', i: rush.instanceId });
    state = applyHouseIntent(state, played[1]).state;
    played.push({ t: 'end' });
    const log = walkAwayLog(played);
    expect(log).toEqual([...played, { t: 'concede' }]);
    expect(replayHouseFight(setup(), log)).toMatchObject({ ok: true, won: false, winner: 'opponent' });
    // The fight's own log is not touched.
    expect(played).toHaveLength(3);
  });

  it('cannot be used to turn a finished win into anything: a closed fight takes no more', () => {
    const won = replayHouseFight(setup(), [{ t: 'mulligan', toss: [] }, { t: 'concede' }]);
    expect(won.won).toBe(false);
    expect(replayHouseFight(setup(), [...walkAwayLog([]), { t: 'concede' }])).toMatchObject({ ok: false, reason: 'closed' });
  });
});

describe('reward catalog rarity', () => {
  it('names a rarity for every combat card the verifier can deal', () => {
    const missing = COMBAT_CATALOG.filter((card) => !CARD_RARITY[String(card.id)]);
    expect(missing.map((card) => card.id)).toEqual([]);
  });
});

describe('opponent set', () => {
  const catalog = [
    body(10, 2, 2, 'none', 2),
    { ...body(11, 3, 3, 'taunt', 3), rarity: 'rare' },
    { ...body(12, 4, 4, 'none', 4), rarity: 'epic' },
    { ...body(13, 1, 1, 'none', 1), rarity: 'common' },
    { ...body(14, 2, 2, 'none', 2), rarity: 'uncommon' },
    { ...body(15, 5, 5, 'none', 5), rarity: 'legendary' },
  ];

  it('is eight cards and stable for a seed', () => {
    const a = rollOpponentIds(catalog, 'easy', sequence(1));
    const b = rollOpponentIds(catalog, 'easy', sequence(1));
    expect(a).toEqual(b);
    expect(a.ids).toHaveLength(8);
    expect(DIFFICULTY_CONFIG.easy).toBe(difficultyProfile(HOUSE_ENGINE_VERSION, 'easy'));
  });

  it('drops a bundled id until its season is active', () => {
    const seasonal = { ...body('xm-desk', 1, 1), rarity: 'common' };
    const open = fightPool([seasonal, catalog[0]], [{ status: 'ended', card_ids: ['xm-desk'] }]);
    expect(open.map((card) => card.id)).toEqual([10]);
    const live = fightPool([seasonal, catalog[0]], [{ status: 'active', card_ids: ['xm-desk'] }]);
    expect(live.map((card) => card.id)).toContain('xm-desk');
  });
});

function sequence(seed) {
  let n = seed;
  return () => {
    n = (n * 16807) % 2147483647;
    return (n & 0xffff) / 0x10000;
  };
}
