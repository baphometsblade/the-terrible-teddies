import { describe, expect, it } from 'vitest';
import { createHouseFight, replayHouseFight } from './houseBattle.js';
import { prepareHouseDeal } from './houseDeal.js';
import {
  HOUSE_ENGINE_VERSION, LEGACY_HOUSE_ENGINE, capSwings, difficultyProfile, engineFromDeal, fatigueDue,
} from './houseEngine.js';

const body = (id, attack, defense, cost = 1) => ({
  id, name: `Card ${id}`, attack, defense, type: 'action', cost, ability: 'none', rarity: 'common',
});

const players = [body('a', 3, 3), body('b', 2, 2), body('c', 2, 2), body('d', 2, 2), body('e', 2, 2)];
const foes = [body(1, 3, 3, 2), body(2, 2, 2, 2), body(3, 2, 2, 1), body(4, 1, 2, 1)];

const setup = (engine) => ({
  seed: 4, difficulty: 'easy', playerCards: players, opponentCards: foes, engine,
});

describe('house engine versions', () => {
  it('treats a ticket with no version, or an unknown one, as the legacy table', () => {
    expect(engineFromDeal(undefined)).toBe(LEGACY_HOUSE_ENGINE);
    expect(engineFromDeal(null)).toBe(LEGACY_HOUSE_ENGINE);
    expect(engineFromDeal(99)).toBe(LEGACY_HOUSE_ENGINE);
    expect(engineFromDeal(HOUSE_ENGINE_VERSION)).toBe(HOUSE_ENGINE_VERSION);
  });

  it('keeps the old easy mods on version 1 and the tuned ones on the live table', () => {
    expect(difficultyProfile(1, 'easy')).toMatchObject({
      attackMod: -1, defenseMod: -1, healthMod: -5, energy: 2, fatigueFromTurn: null, swings: null,
    });
    expect(difficultyProfile(2, 'easy')).toMatchObject({
      healthMod: -5, energy: 1, fatigueFromTurn: 9, swings: 1,
    });
    expect(difficultyProfile(2, 'normal').energy).toBeGreaterThan(difficultyProfile(2, 'easy').energy);
    expect(difficultyProfile(2, 'hard').energy).toBeGreaterThan(difficultyProfile(2, 'normal').energy);
  });

  it('sends the one swing with the hardest bear, and leaves an uncapped wave alone', () => {
    const big = { attack: 5, instanceId: 'big' };
    const spare = { attack: 0, instanceId: 'spare' };
    const runt = { attack: 1, instanceId: 'runt' };
    expect(capSwings([spare, runt, big], 1).map((card) => card.instanceId)).toEqual(['big']);
    expect(capSwings([spare, big], null).map((card) => card.instanceId)).toEqual(['spare', 'big']);
    expect(capSwings([big], 1)).toEqual([big]);
  });

  it('does not fatigue an empty easy keg before the tuned turn, and a nightly still does', () => {
    expect(fatigueDue({ deckEmpty: true, turn: 8, profileFrom: 9 })).toBe(false);
    expect(fatigueDue({ deckEmpty: true, turn: 9, profileFrom: 9 })).toBe(true);
    expect(fatigueDue({ deckEmpty: true, turn: 3, profileFrom: null })).toBe(true);
    expect(fatigueDue({ deckEmpty: false, turn: 8, nightlyFrom: 8, profileFrom: 9 })).toBe(true);
  });

  it('stamps the live version onto a new deal', () => {
    const prepared = prepareHouseDeal({
      seed: 3,
      playerIds: [1, 2, 3, 4, 5],
      difficulty: 'easy',
      catalog: [body(1, 2, 2), body(2, 2, 2), body(3, 2, 2), body(4, 1, 1), body(5, 2, 3), body(6, 2, 2)],
    });
    expect(prepared.ok).toBe(true);
    expect(prepared.deal.engine).toBe(HOUSE_ENGINE_VERSION);
  });

  it('replays a version-1 log on the version-1 mods, which hit softer than the live table', () => {
    const attackOf = (fight) => [...fight.opponent.field, ...fight.opponent.deck].find((card) => card.id === 1).attack;
    const legacy = createHouseFight(setup(1));
    const live = createHouseFight(setup(2));
    expect(attackOf(legacy)).toBe(2);
    expect(attackOf(live)).toBe(3);
    expect(legacy.fatigueFromTurn).toBeNull();
    expect(live.fatigueFromTurn).toBe(9);
    expect(legacy.opponent.maxHp).toBe(25);
    expect(live.opponent.maxHp).toBe(25);

    const actions = [{ t: 'mulligan', toss: [] }, { t: 'end' }];
    const again = replayHouseFight(setup(1), actions);
    expect(again.ok).toBe(true);
    expect(attackOf(again.state)).toBe(2);
    expect(again.state.engine).toBe(1);
    const shifted = replayHouseFight(setup(2), actions);
    expect(shifted.ok).toBe(true);
    expect(attackOf(shifted.state)).toBe(3);
  });
});
