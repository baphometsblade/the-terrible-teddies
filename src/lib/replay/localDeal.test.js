import { describe, expect, it } from 'vitest';
import { COMBAT_CATALOG } from '../combat/catalog.js';
import { OPPONENT_GOONS } from '../../data/opponentRoster.js';
import { BOSS_CARD } from '../houseRules.js';
import { CREWS } from '../dailyFight.js';
import { NAUGHTY_CREW } from '../../data/naughtyList.js';
import { HOUSE_ENGINE_VERSION } from '../houseEngine.js';
import { prepareHouseDeal } from '../houseDeal.js';
import { rewardCatalog } from '../houseCards.js';
import { applyHouseIntent, createHouseFight } from '../houseBattle.js';
import { packHouseLog, playLog } from './codec.js';
import { cardsFromReplayCatalog, localHouseDeal } from './localDeal.js';
import { beginBoardTape, noteBoard, packBoardTape, seeBoard, takeBoardTape } from './boardTape.js';

const playerIds = COMBAT_CATALOG.slice(0, 8).map((card) => card.id);

function playShort(deal, seed = 11) {
  const playerCards = cardsFromReplayCatalog(deal.player_ids);
  const opponentCards = cardsFromReplayCatalog(deal.opponent_ids);
  let state = createHouseFight({
    seed,
    playerCards,
    opponentCards,
    difficulty: deal.difficulty,
    ruleId: deal.rule,
    engine: deal.engine,
  });
  const actions = [];
  const push = (intent) => {
    const step = applyHouseIntent(state, intent);
    expect(step.ok, step.reason).toBe(true);
    state = step.state;
    actions.push(intent);
  };
  push({ t: 'mulligan', toss: [] });
  if (state.phase !== 'over') push({ t: 'concede' });
  return { actions, state };
}

describe('a board-dealt house night', () => {
  it('knows every opponent character a house fight can deal', () => {
    const catalog = rewardCatalog();
    const ids = new Set();
    for (const card of OPPONENT_GOONS) ids.add(card.id);
    ids.add(BOSS_CARD.id);
    for (const crew of CREWS) for (const id of crew.cards) ids.add(id);
    for (const id of NAUGHTY_CREW.cards) ids.add(id);
    for (const difficulty of ['easy', 'normal', 'hard']) {
      for (let seed = 1; seed <= 24; seed += 1) {
        const prepared = prepareHouseDeal({
          seed, playerIds, difficulty, rule: 'standard', catalog, waves: ['lg'],
        });
        expect(prepared.ok, `${difficulty} ${seed}`).toBe(true);
        for (const id of prepared.deal.opponent_ids) ids.add(id);
      }
    }
    for (const id of ids) {
      expect(cardsFromReplayCatalog([id]), String(id)).not.toBeNull();
      const deal = localHouseDeal({
        playerIds,
        opponentIds: [id],
        difficulty: 'easy',
        rule: 'standard',
      });
      expect(deal, String(id)).not.toBeNull();
      const played = playShort(deal, 3);
      const log = packHouseLog({
        seed: 3,
        engine: HOUSE_ENGINE_VERSION,
        deal,
        names: ['Ada', 'Chuck'],
        kind: 'house',
        actions: played.actions,
      });
      expect(log, String(id)).not.toBeNull();
      expect(log.walk).toBe('house');
      const walked = playLog(log);
      expect(walked.ok, String(id)).toBe(true);
      expect(walked.hash).toBe(log.hash);
    }
  });

  it('replays a board-dealt night from the table that was shown, goons included', () => {
    const goon = OPPONENT_GOONS[0];
    const player = COMBAT_CATALOG[0];
    const hand = [{ ...player, instanceId: 'p-1-0', currentHp: player.defense }];
    const foe = { ...goon, instanceId: 'o-101-0', currentHp: goon.defense };
    beginBoardTape({
      hand, deck: [], foeField: [foe], foeDeck: [], php: 30, ohp: 28, energy: 1,
    });
    seeBoard({ php: 30, ohp: 28, hand, deck: [], pf: [], of: [foe] });
    noteBoard({ t: 'mulligan', s: 'a' });
    seeBoard({ php: 0, ohp: 28, hand, deck: [], pf: [], of: [foe] });
    noteBoard({ t: 'concede', s: 'a' });
    const log = packBoardTape(takeBoardTape(), { names: ['Ada', 'Chuck'], kind: 'house' });
    expect(log?.board).toBe(1);
    expect(log.walk).toBe('house');
    const walked = playLog(log);
    expect(walked.ok).toBe(true);
    const last = walked.frames.at(-1);
    expect(last.seats.a.health).toBe(0);
    expect(last.seats.b.health).toBe(28);
    expect(walked.winner).toBe('opponent');
    expect(last.seats.b.field[0].id).toBe(goon.id);
  });

  it('keeps an ordinary multi-turn board night inside the save budget', () => {
    const player = COMBAT_CATALOG[0];
    const goon = OPPONENT_GOONS[0];
    const hand = Array.from({ length: 5 }, (_, i) => ({ ...player, instanceId: `p-${player.id}-${i}`, currentHp: player.defense }));
    const foe = { ...goon, instanceId: `o-${goon.id}-0`, currentHp: goon.defense };
    beginBoardTape({
      hand, deck: [], foeField: [foe], foeDeck: [], php: 30, ohp: 30, energy: 1,
    });
    for (let turn = 0; turn < 16; turn += 1) {
      seeBoard({ php: 30 - turn, ohp: 30, hand, deck: [], pf: [], of: [foe] });
      noteBoard({ t: 'end', s: 'a' });
      seeBoard({ php: 29 - turn, ohp: 30, hand, deck: [], pf: [], of: [{ ...foe, currentHp: Math.max(1, goon.defense - turn) }] });
      noteBoard({ t: 'attack', s: 'b', a: foe.instanceId, g: 'face' });
    }
    seeBoard({ php: 0, ohp: 30, hand, deck: [], pf: [], of: [foe] });
    noteBoard({ t: 'concede', s: 'a' });
    const log = packBoardTape(takeBoardTape(), { names: ['Ada', 'Chuck'] });
    expect(log).not.toBeNull();
    expect(JSON.stringify(log).length).toBeLessThanOrEqual(8192);
    const walked = playLog(log);
    expect(walked.ok).toBe(true);
    expect(walked.frames.at(-1).seats.a.health).toBe(0);
    expect(walked.winner).toBe('opponent');
  });

  it('refuses a deal whose ids the replay catalog does not hold', () => {
    expect(localHouseDeal({
      playerIds, opponentIds: [998], difficulty: 'easy', rule: 'standard',
    })).toBeNull();
  });
});
