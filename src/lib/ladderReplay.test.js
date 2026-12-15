import { describe, expect, it } from 'vitest';
import { rewardCatalog } from './houseCards';
import { lookupCards } from './houseDeal';
import {
  applyHouseIntent, createHouseFight, houseHash, replayHouseFight,
} from './houseBattle';
import { engineFromDeal, HOUSE_ENGINE_VERSION, LEGACY_HOUSE_ENGINE } from './houseEngine';
import { ladderResultPath, prepareLadderDeal } from './ladderDeal';

const MATCH = '11111111-1111-4111-8111-111111111111';
const catalog = rewardCatalog();

function ghostSetup(seed, ghostDeck, playerIds) {
  const prepared = prepareLadderDeal({ matchId: MATCH, playerIds, ghostDeck, catalog });
  expect(prepared.ok).toBe(true);
  const playerCards = lookupCards(catalog, prepared.deal.player_ids);
  const opponentCards = lookupCards(catalog, prepared.deal.opponent_ids);
  expect(playerCards).toBeTruthy();
  expect(opponentCards).toBeTruthy();
  return {
    prepared,
    setup: {
      seed,
      playerCards,
      opponentCards,
      difficulty: prepared.deal.difficulty,
      ruleId: prepared.deal.rule,
      engine: engineFromDeal(prepared.deal.engine),
    },
  };
}

describe('ladder ghost replay', () => {
  it('locks the ghost snapshot as catalog ids, and leaves an unlocked deal on the legacy path', () => {
    const { prepared } = ghostSetup(4, [191, 192, 1, 2, 3, 4, 5, 6, 7, 8], [1, 2, 3, 4, 5]);
    expect(prepared.deal.opponent_ids[0]).toBe('hd-sash');
    expect(prepared.deal.opponent_ids[1]).toBe('hd-veil');
    expect(prepared.deal.opponent_ids[2]).toBe(1);
    expect(prepared.deal.ghost_deck).toEqual([191, 192, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(prepared.deal.difficulty).toBe('normal');
    expect(prepared.deal.rule).toBe('standard');
    expect(prepared.deal.engine).toBe(HOUSE_ENGINE_VERSION);
    expect(engineFromDeal(prepared.deal.engine)).toBe(HOUSE_ENGINE_VERSION);
    expect(ladderResultPath(prepared.deal)).toBe('verify');
    expect(ladderResultPath(null)).toBe('legacy');
    expect(ladderResultPath({ opponent_ids: [1, 2, 3] })).toBe('legacy');
    expect(prepareLadderDeal({
      matchId: MATCH, playerIds: [1], ghostDeck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], catalog,
    }).ok).toBe(false);
  });

  it('replays a seeded ghost fight to the same table the board steps', () => {
    const ghostDeck = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const playerIds = [80, 80, 80, 80, 80, 96, 97, 98, 9, 13];
    const { setup } = ghostSetup(11, ghostDeck, playerIds);
    let state = createHouseFight(setup);
    const play = (intent) => {
      const step = applyHouseIntent(state, intent);
      expect(step.ok, step.reason).toBe(true);
      state = step.state;
    };
    play({ t: 'mulligan', toss: [] });
    const rush = state.player.hand.find((card) => card.ability === 'rush' && state.player.energy >= card.cost);
    if (rush) play({ t: 'play', i: rush.instanceId });
    const ready = state.player.field.find((card) => card.type === 'action' && !card.summoningSick && !card.hasAttacked);
    if (ready && state.phase !== 'over' && state.opponent.field.every((card) => card.type !== 'action')) {
      play({ t: 'attack', a: ready.instanceId, g: 'face' });
    }
    if (state.phase !== 'over') play({ t: 'end' });
    if (state.phase !== 'over') play({ t: 'concede' });

    const replay = replayHouseFight(setup, state.actions);
    expect(replay.ok).toBe(true);
    expect(replay.hash).toBe(houseHash(state));
    expect(replay.winner).toBe(state.winner);
    expect(replay.won).toBe(state.winner === 'player');
    expect(replay.state.player.hp).toBe(state.player.hp);
    expect(replay.state.opponent.hp).toBe(state.opponent.hp);
    expect(replay.state.stats).toEqual(state.stats);
    expect(state.engine).toBe(HOUSE_ENGINE_VERSION);
    expect(replay.state.engine).toBe(HOUSE_ENGINE_VERSION);
  });

  it('replays a ticket with no engine field on engine 1', () => {
    const { prepared, setup } = ghostSetup(11, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [80, 80, 80, 80, 80, 96, 97, 98, 9, 13]);
    const stored = { ...prepared.deal };
    delete stored.engine;
    expect(engineFromDeal(stored.engine)).toBe(LEGACY_HOUSE_ENGINE);
    const tuned = createHouseFight(setup);
    const legacy = createHouseFight({ ...setup, engine: engineFromDeal(stored.engine) });
    expect(tuned.engine).toBe(HOUSE_ENGINE_VERSION);
    expect(legacy.engine).toBe(LEGACY_HOUSE_ENGINE);
    expect(tuned.difficulty).toBe('normal');
    expect(legacy.difficulty).toBe('normal');
    expect(legacy.opponent.maxHp).not.toBe(tuned.opponent.maxHp);
    const step = applyHouseIntent(legacy, { t: 'mulligan', toss: [] });
    expect(step.ok).toBe(true);
    const replay = replayHouseFight({ ...setup, engine: engineFromDeal(stored.engine) }, step.state.actions);
    expect(replay.ok).toBe(true);
    expect(replay.state.engine).toBe(LEGACY_HOUSE_ENGINE);
    expect(replay.hash).toBe(houseHash(step.state));
  });
});
