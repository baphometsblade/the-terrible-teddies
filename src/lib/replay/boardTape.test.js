import { describe, expect, it } from 'vitest';
import { COMBAT_CATALOG } from '../combat/catalog.js';
import { OPPONENT_GOONS } from '../../data/opponentRoster.js';
import { BOSS_CARD } from '../houseRules.js';
import { CREWS } from '../dailyFight.js';
import { NAUGHTY_CREW } from '../../data/naughtyList.js';
import { rewardCatalog } from '../houseCards.js';
import { HOUSE_ENGINE_VERSION } from '../houseEngine.js';
import { prepareHouseDeal } from '../houseDeal.js';
import { logProblem, playLog } from './codec.js';
import { filmHouseLog } from './houseFilm.js';
import { beginBoardTape, noteBoard, packBoardTape, seeBoard, takeBoardTape } from './boardTape.js';

const player = COMBAT_CATALOG.slice(0, 8).map((card, idx) => ({
  ...card, instanceId: `p-${card.id}-${idx}`, currentHp: card.defense,
}));
const goon = (card, idx) => ({
  ...card, instanceId: `o-${card.id}-${idx}`, currentHp: card.defense,
});

function nightOf(foeCards) {
  const foe = foeCards.map(goon);
  beginBoardTape({
    hand: player.slice(0, 5),
    deck: player.slice(5),
    foeField: foe.slice(0, 1),
    foeDeck: foe.slice(1),
    php: 30,
    ohp: 25,
    energy: 3,
  });
  seeBoard({
    php: 30, ohp: 25, hand: player.slice(0, 5), deck: player.slice(5), pf: [], of: foe.slice(0, 1),
  });
  noteBoard({ t: 'mulligan', s: 'a' });
  seeBoard({
    php: 30, ohp: 18, hand: player.slice(1, 5), deck: player.slice(5),
    pf: [{ ...player[0], currentHp: player[0].defense }],
    of: foe.slice(0, 1),
  });
  noteBoard({ t: 'play', s: 'a', i: player[0].instanceId });
  seeBoard({
    php: 30, ohp: 0, hand: player.slice(1, 5), deck: player.slice(5),
    pf: [{ ...player[0], currentHp: player[0].defense }],
    of: [],
  });
  noteBoard({ t: 'attack', s: 'a', a: player[0].instanceId, g: 'face' });
  return packBoardTape(takeBoardTape(), { names: ['Ada', 'Chuck'], kind: 'house' });
}

describe('a fight the board dealt itself', () => {
  it('packs a night whose opening, health and Chuck regulars match the table', () => {
    const log = nightOf(OPPONENT_GOONS.slice(0, 4));
    expect(log?.walk).toBe('house');
    expect(log?.board).toBe(1);
    expect(logProblem(log)).toBeNull();
    const played = playLog(log);
    expect(played.ok, played.error).toBe(true);
    expect(played.winner).toBe('player');
    const last = played.frames.at(-1);
    expect(last.seats.a.health).toBe(30);
    expect(last.seats.b.health).toBe(0);
    expect(played.frames[0].seats.b.field[0].id).toBe(OPPONENT_GOONS[0].id);
    const filmed = filmHouseLog(log);
    expect(filmed.ok).toBe(true);
    expect(filmed.frames.at(-1).seats.b.health).toBe(0);
  });

  it('replays every opponent a house fight can deal, including moves', () => {
    const catalog = rewardCatalog();
    const ids = new Set([
      ...OPPONENT_GOONS.map((card) => card.id),
      BOSS_CARD.id,
      ...CREWS.flatMap((crew) => crew.cards),
      ...NAUGHTY_CREW.cards,
    ]);
    for (const difficulty of ['easy', 'normal', 'hard']) {
      const prepared = prepareHouseDeal({
        playerIds: player.map((card) => card.id),
        difficulty,
        engine: HOUSE_ENGINE_VERSION,
        seed: 11,
        catalog: rewardCatalog(),
      });
      for (const id of prepared.deal.opponent_ids) ids.add(id);
    }
    for (const id of ids) {
      const card = catalog.find((row) => String(row.id) === String(id));
      expect(card, `missing catalog row ${id}`).toBeTruthy();
      const log = nightOf([card, ...OPPONENT_GOONS.slice(0, 3)]);
      expect(log, `unpackable opponent ${id}`).toBeTruthy();
      const played = playLog(log);
      expect(played.ok, `${id}: ${played.error}`).toBe(true);
      expect(played.frames[0].seats.b.field[0].id).toBe(card.id);
    }
  });

  it('records a bear\'s own move as its own beat', () => {
    const foe = OPPONENT_GOONS.slice(0, 3).map(goon);
    beginBoardTape({
      hand: player.slice(0, 5), deck: player.slice(5), foeField: foe.slice(0, 1), foeDeck: foe.slice(1),
      php: 30, ohp: 25, energy: 3,
    });
    seeBoard({
      php: 30, ohp: 22, hand: player.slice(0, 5), deck: player.slice(5),
      pf: [{ ...player[0] }], of: foe.slice(0, 1),
    });
    noteBoard({ t: 'move', s: 'a', i: player[0].instanceId });
    const log = packBoardTape(takeBoardTape(), { names: ['Ada', 'Chuck'] });
    expect(log.actions.some((row) => row.t === 'move')).toBe(true);
    const played = playLog(log);
    expect(played.ok).toBe(true);
    expect(played.frames.at(-1).caption).toMatch(/move/i);
    expect(played.frames.at(-1).seats.b.health).toBe(22);
  });
});
