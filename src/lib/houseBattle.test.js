import { describe, expect, it } from 'vitest';
import { BATTLE_XP } from '@/stores/gameStore';
import { battleCoins } from '@/lib/battleCoins';
import { DIFFICULTY_CONFIG } from '@/data/opponentRoster';
import { COMBAT_CATALOG } from '@/lib/combat/catalog';
import { CARD_RARITY } from '@/data/cardRarity';
import { fightPool, rollOpponentIds } from '@/lib/houseDeal';
import {
  HOUSE_BATTLE_XP, applyHouseIntent, createHouseFight, houseHash, housePayout, replayHouseFight,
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
    expect(DIFFICULTY_CONFIG.easy.healthMod).toBe(-5);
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
