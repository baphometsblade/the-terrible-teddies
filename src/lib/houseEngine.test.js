import { describe, expect, it } from 'vitest';
import { createHouseFight, replayHouseFight } from './houseBattle.js';
import { MODIFIERS, nightOn } from './dailyFight.js';
import { rewardCatalog } from './houseCards.js';
import { prepareHouseDeal } from './houseDeal.js';
import { prepareLadderDeal } from './ladderDeal.js';
import {
  HOUSE_ENGINE_VERSION, HOUSE_ENGINES, LEGACY_HOUSE_ENGINE, UNNAMED_HOUSE_ENGINE, capSwings, chuckEnergy,
  difficultyProfile, engineFromDeal, fatigueDue, hasMoves, sharedHouseEngine,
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
    for (const engine of HOUSE_ENGINES) expect(engineFromDeal(engine)).toBe(engine);
    expect(HOUSE_ENGINES).toEqual([LEGACY_HOUSE_ENGINE, UNNAMED_HOUSE_ENGINE, 3, 4, HOUSE_ENGINE_VERSION]);
  });

  // A locked deal is replayed on these for as long as its ticket or its replay
  // is kept. A figure that moves here is a fight that no longer adds up.
  it('never edits a table that has been dealt from', () => {
    const table = (engine) => Object.fromEntries(['easy', 'normal', 'hard'].map((name) => {
      const { goonCount, rarities, attackMod, defenseMod, healthMod, fatigueFromTurn, swings } = difficultyProfile(engine, name);
      const energy = [1, 2, 3, 4, 5, 20].map((turn) => chuckEnergy(engine, name, turn));
      return [name, [goonCount, rarities.join(), attackMod, defenseMod, healthMod, energy.join(), fatigueFromTurn, swings]];
    }));
    expect(table(1)).toEqual({
      easy: [5, 'common,uncommon', -1, -1, -5, '2,2,2,2,2,2', null, null],
      normal: [4, 'common,uncommon,rare', 0, 0, 0, '3,3,3,3,3,3', null, null],
      hard: [2, 'rare,epic,legendary', 1, 1, 5, '4,4,4,4,4,4', null, null],
    });
    expect(table(2)).toEqual({
      easy: [2, 'common', 0, 0, -5, '1,1,1,1,1,1', 9, 1],
      normal: [3, 'uncommon,rare,epic', 1, 0, 6, '4,4,4,4,4,4', null, null],
      hard: [2, 'rare,epic,legendary', 1, 1, 10, '5,5,5,5,5,5', null, null],
    });
    expect(table(3)).toEqual({ ...table(2), easy: [3, 'common', -1, 0, 0, '1,2,2,3,3,3', 9, 1] });
  });

  // Version 4 is version 3 with a move on every bear, and a shorter bar on Easy
  // to pay for them (houseSim.test.js holds what that is worth).
  it('changes one figure between versions 3 and 4', () => {
    expect(hasMoves(3)).toBe(false);
    expect(hasMoves(4)).toBe(true);
    expect(difficultyProfile(4, 'easy')).toEqual({ ...difficultyProfile(3, 'easy'), healthMod: -5 });
    for (const name of ['normal', 'hard']) expect(difficultyProfile(4, name)).toEqual(difficultyProfile(3, name));
    expect(difficultyProfile(4, 'ladder')).toEqual(difficultyProfile(3, 'ladder'));
  });

  it('keeps version 4\'s table on version 5, where only Chuck\'s judgement moves', () => {
    expect(hasMoves(5)).toBe(true);
    for (const name of ['easy', 'normal', 'hard', 'ladder']) {
      expect(difficultyProfile(5, name)).toEqual(difficultyProfile(4, name));
    }
  });

  it('changes nothing on Normal and Hard between versions 2 and 3', () => {
    for (const name of ['normal', 'hard']) expect(difficultyProfile(3, name)).toEqual(difficultyProfile(2, name));
  });

  it('steps Easy\'s energy up for the crew he rolls, and leaves a night\'s crew on the old budget', () => {
    const over = (night) => [1, 2, 3, 4, 9].map((turn) => chuckEnergy(3, 'easy', turn, night));
    expect(over(null)[0]).toBe(1);
    expect(over(null).at(-1)).toBeGreaterThan(over(null)[0]);
    // A night's crew keeps its printed stats, so nothing pays for more energy.
    expect(over(MODIFIERS[0])).toEqual([1, 1, 1, 1, 1]);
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

// The page and the function are deployed apart, and a tab stays open for days.
// The page names the engines it knows, as it names its card waves; the function
// stamps the highest one both know. The fight is then played, and replayed, on
// what the stamp says and on nothing else.
describe('a page and a function of different ages', () => {
  // The function before version 3 read no such list and stamped its own version.
  const olderFunction = () => 2;
  const newerFunction = (body) => sharedHouseEngine(body.engines);
  const olderPage = {};
  const newerPage = { engines: [...HOUSE_ENGINES] };

  it.each([
    ['both new', newerPage, newerFunction, 5],
    ['a tab from before moves', { engines: [1, 2, 3] }, newerFunction, 3],
    ['an older open tab', olderPage, newerFunction, 2],
    ['an older deployed function', newerPage, olderFunction, 2],
    ['both old', olderPage, olderFunction, 2],
  ])('%s: the stamp is one both can play', (_name, page, stampOf, version) => {
    const stamp = stampOf(page);
    expect(stamp).toBe(version);
    // The page plays the stamp, and so does the replay. An older page knows 1 and 2.
    expect(page.engines || [1, 2]).toContain(stamp);
    expect(engineFromDeal(stamp)).toBe(version);
  });

  it('falls back to version 2 for a list it cannot use, and never past what it knows itself', () => {
    for (const list of [undefined, null, [], 'three', [99], [null], ['x']]) expect(sharedHouseEngine(list)).toBe(2);
    expect(sharedHouseEngine([1])).toBe(1);
    expect(sharedHouseEngine([1, 2, 3])).toBe(3);
    expect(sharedHouseEngine([1, 2, 3, 4, 5])).toBe(5);
    expect(sharedHouseEngine([1, 2, 3, 4])).toBe(4);
  });

  it('plays the stamped version from the deal to the replay, for a house fight and for a ghost', () => {
    const catalog = rewardCatalog();
    const mine = [1, 2, 3, 4, 5, 6, 30, 40, 41, 42];
    for (const engine of [2, 3, 4]) {
      const house = prepareHouseDeal({ seed: 5, playerIds: mine, difficulty: 'easy', catalog, engine });
      expect(house.deal.engine).toBe(engine);
      const ghost = prepareLadderDeal({
        matchId: '11111111-1111-4111-8111-111111111111', playerIds: mine, ghostDeck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], catalog, engine,
      });
      expect(ghost.deal.engine).toBe(engine);
    }
  });
});

describe('a night one version starts earlier than another', () => {
  const lastCall = MODIFIERS.find((row) => row.id === 'last-call');
  const clockOf = (engine) => {
    let state = createHouseFight({
      seed: 4, difficulty: 'hard', playerCards: Array(30).fill(players[1]), opponentCards: foes, nightly: lastCall, engine,
    });
    return state.nightly.fatigueFromTurn;
  };

  it('keeps turn 8 for a deal locked on version 1 or 2, whatever the night is called now', () => {
    expect(clockOf(1)).toBe(8);
    expect(clockOf(2)).toBe(8);
    expect(clockOf(3)).toBe(lastCall.fatigueFromTurn);
  });

  it('describes a night as the version it was dealt on plays it', () => {
    for (const engine of [1, 2]) {
      expect(nightOn(lastCall, engine)).toMatchObject({
        id: 'last-call',
        name: 'Last Call at Eight',
        flavour: 'The lights come up on turn 8, finished or not.',
        rules: 'From turn 8, both sides take fatigue at the start of the turn.',
        fatigueFromTurn: 8,
      });
    }
    expect(nightOn(lastCall, 3)).toEqual(lastCall);
    for (const other of MODIFIERS.filter((row) => row !== lastCall)) {
      for (const engine of HOUSE_ENGINES) expect(nightOn(other, engine)).toBe(other);
    }
    expect(nightOn(null, 2)).toBeNull();
  });
});
