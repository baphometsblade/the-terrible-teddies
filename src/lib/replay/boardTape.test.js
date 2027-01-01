import { describe, expect, it } from 'vitest';
import { COMBAT_CATALOG } from '../combat/catalog.js';
import { OPPONENT_GOONS } from '../../data/opponentRoster.js';
import { BOSS_CARD } from '../houseRules.js';
import { CREWS } from '../dailyFight.js';
import { NAUGHTY_CREW } from '../../data/naughtyList.js';
import { rewardCatalog } from '../houseCards.js';
import { HOUSE_ENGINE_VERSION } from '../houseEngine.js';
import { prepareHouseDeal } from '../houseDeal.js';
import { logBytes, logProblem, playLog, REPLAY_BYTE_BUDGET } from './codec.js';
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

  it('keeps the hand when a later snapshot has no hand of its own', () => {
    const foe = OPPONENT_GOONS.slice(0, 2).map(goon);
    beginBoardTape({
      hand: player.slice(0, 5), deck: player.slice(5), foeField: foe.slice(0, 1), foeDeck: foe.slice(1),
      php: 30, ohp: 25, energy: 3,
    });
    seeBoard({ php: 22, ohp: 25, pf: [], of: foe.slice(0, 1) });
    noteBoard({ t: 'attack', s: 'b', a: foe[0].instanceId, g: 'face' });
    seeBoard({
      php: 22, ohp: 25, foeDeck: [], pf: foe.slice(1), of: foe.slice(0, 1),
    });
    noteBoard({ t: 'play', s: 'b', i: foe[1].instanceId });
    const log = packBoardTape(takeBoardTape(), { names: ['Ada', 'Chuck'] });
    const played = playLog(log);
    expect(played.ok, played.error).toBe(true);
    expect(played.frames[1].seats.a.hand).toHaveLength(5);
    expect(played.frames[0].seats.a.deckCount).toBe(3);
    expect(played.frames[0].seats.b.deckCount).toBe(1);
    expect(played.frames.at(-1).seats.b.deckCount).toBe(0);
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
    seeBoard({
      php: 30, ohp: 18, hand: player.slice(0, 5), deck: player.slice(5),
      pf: [{ ...player[0], moveUsed: true }], of: [{ ...foe[0], moveUsed: true }],
    });
    noteBoard({ t: 'move', s: 'b', i: foe[0].instanceId });
    seeBoard({
      php: 30, ohp: 18, hand: player.slice(0, 5), deck: player.slice(5),
      pf: [{ ...player[0] }], of: [{ ...foe[0] }],
    });
    noteBoard({ t: 'end', s: 'b' });
    const log = packBoardTape(takeBoardTape(), { names: ['Ada', 'Chuck'] });
    expect(log.actions.some((row) => row.t === 'move' && row.s === 'a')).toBe(true);
    expect(log.actions.some((row) => row.t === 'move' && row.s === 'b')).toBe(true);
    const played = playLog(log);
    expect(played.ok).toBe(true);
    expect(played.frames.at(-2).seats.b.field[0].moveUsed).toBe(true);
    expect(played.frames.at(-1).seats.b.field[0].moveUsed).toBe(false);
    expect(played.frames.at(-1).seats.b.health).toBe(18);
  });

  it('refuses a board card whose attack is not a number', () => {
    const log = nightOf(OPPONENT_GOONS.slice(0, 2));
    log.open.cards[0].a = { n: 1 };
    log.hash = null;
    expect(logProblem(log)).toBe('deck');
  });

  it('awards a simultaneous knockout to the player', () => {
    const foe = OPPONENT_GOONS.slice(0, 2).map(goon);
    beginBoardTape({
      hand: player.slice(0, 5), deck: player.slice(5), foeField: foe.slice(0, 1), foeDeck: foe.slice(1),
      php: 30, ohp: 25, energy: 3,
    });
    seeBoard({
      php: 0, ohp: 0, hand: player.slice(0, 5), deck: player.slice(5), pf: [], of: [],
    });
    noteBoard({ t: 'attack', s: 'a', a: player[0].instanceId, g: 'face' });
    const log = packBoardTape(takeBoardTape(), { names: ['Ada', 'Chuck'] });
    const played = playLog(log);
    expect(played.ok, played.error).toBe(true);
    expect(played.winner).toBe('player');
    expect(played.frames.at(-1).seats.a.health).toBe(0);
    expect(played.frames.at(-1).seats.b.health).toBe(0);
  });

  it('keeps a long night inside the save budget, with the last table intact', () => {
    const foe = OPPONENT_GOONS.slice(0, 4).map(goon);
    beginBoardTape({
      hand: player.slice(0, 5), deck: player.slice(5), foeField: foe.slice(0, 1), foeDeck: foe.slice(1),
      php: 30, ohp: 30, energy: 3,
    });
    let php = 30;
    let ohp = 30;
    const field = [{ ...player[0] }];
    for (let i = 0; i < 180; i += 1) {
      php = Math.max(1, 30 - (i % 7));
      ohp = Math.max(1, 30 - (i % 5));
      seeBoard({
        php, ohp, hand: player.slice(0, 5), deck: player.slice(5),
        pf: field, of: foe.slice(0, 1),
      });
      noteBoard({ t: 'attack', s: i % 2 ? 'b' : 'a', a: player[0].instanceId, g: 'face' });
    }
    seeBoard({
      php: 4, ohp: 0, hand: player.slice(1, 5), deck: player.slice(5),
      pf: field, of: [],
    });
    noteBoard({ t: 'end', s: 'a' });
    const log = packBoardTape(takeBoardTape(), { names: ['Ada', 'Chuck'] });
    expect(log).toBeTruthy();
    expect(logBytes(log)).toBeLessThanOrEqual(REPLAY_BYTE_BUDGET);
    const text = JSON.stringify(log);
    let extra = 0;
    let inStr = false;
    let esc = false;
    for (const ch of text) {
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === ':' || ch === ',') extra += 1;
    }
    expect(text.length + extra).toBeLessThanOrEqual(REPLAY_BYTE_BUDGET);
    const played = playLog(log);
    expect(played.ok, played.error).toBe(true);
    expect(played.winner).toBe('player');
    expect(played.frames.at(-1).seats.a.health).toBe(4);
    expect(played.frames.at(-1).seats.b.health).toBe(0);
  });

  it('keeps each opponent swing on the table that swing left', () => {
    const foe = OPPONENT_GOONS.slice(0, 2).map(goon);
    beginBoardTape({
      hand: player.slice(0, 5), deck: player.slice(5), foeField: foe, foeDeck: [],
      php: 30, ohp: 25, energy: 3,
    });
    seeBoard({
      php: 24, ohp: 25, hand: player.slice(0, 5), deck: player.slice(5), pf: [], of: foe,
    });
    noteBoard({ t: 'attack', s: 'b', a: foe[0].instanceId, g: 'face' });
    seeBoard({
      php: 17, ohp: 25, hand: player.slice(0, 5), deck: player.slice(5), pf: [], of: foe,
    });
    noteBoard({ t: 'attack', s: 'b', a: foe[1].instanceId, g: 'face' });
    const log = packBoardTape(takeBoardTape(), { names: ['Ada', 'Chuck'] });
    const played = playLog(log);
    expect(played.ok, played.error).toBe(true);
    expect(played.frames[1].seats.a.health).toBe(24);
    expect(played.frames[2].seats.a.health).toBe(17);
  });
});
