import { describe, expect, it } from 'vitest';
import { COMBAT_CATALOG } from '../combat/catalog.js';
import { OPPONENT_GOONS } from '../../data/opponentRoster.js';
import { HOUSE_ENGINE_VERSION } from '../houseEngine.js';
import { ENGINE_VERSION, logBytes, logProblem, packHouseLog, playLog, REPLAY_BYTE_BUDGET } from './codec.js';
import { filmHouseLog } from './houseFilm.js';
import { nightNote } from './nightList.js';
import { nightTitle } from './nightTitle.js';

// The save -> list -> play path a house night takes, without a live account:
// packHouseLog is what GameBoard stores, replay_put keeps v = 1 and kind
// house, replay_mine lists the summary, and playLog walks walk: 'house'.

function houseNight() {
  const playerIds = COMBAT_CATALOG.slice(0, 8).map((card) => card.id);
  const opponentIds = OPPONENT_GOONS.slice(0, 4).map((card) => card.id);
  return packHouseLog({
    seed: 11,
    engine: HOUSE_ENGINE_VERSION,
    deal: {
      player_ids: playerIds, opponent_ids: opponentIds, difficulty: 'easy', rule: 'standard', modifier: null,
    },
    names: ['Ada', 'Chuck'],
    kind: 'house',
    actions: [{ t: 'mulligan', toss: [] }, { t: 'end' }, { t: 'concede' }],
  });
}

describe('house replay save, list, and play', () => {
  it('packs a night the database will keep and the player can list and walk', () => {
    const log = houseNight();
    expect(log).not.toBeNull();
    expect(log.v).toBe(ENGINE_VERSION);
    expect(log.v).toBe(1);
    expect(log.walk).toBe('house');
    expect(log.kind).toBe('house');
    expect(logProblem(log)).toBeNull();
    expect(logBytes(log)).toBeLessThanOrEqual(REPLAY_BYTE_BUDGET);
    expect(logBytes(log)).toBeLessThanOrEqual(8192);

    const listed = {
      id: 'night-1',
      kind: log.kind,
      names: log.names,
      created_at: '2026-12-28T12:00:00.000Z',
    };
    expect(nightTitle(listed.names)).toBe('Ada · Chuck');
    expect(nightNote(listed)).toMatch(/^House fight · /);

    const walked = playLog(log);
    expect(walked.ok).toBe(true);
    expect(walked.hash).toBe(log.hash);

    const { ok, hash, frames } = filmHouseLog(log);
    expect({ ok, hash }).toEqual({ ok: true, hash: log.hash });
    expect(frames.length).toBeGreaterThan(log.actions.length);
    expect(frames[0].seats.b.hand).toEqual([]);
    expect(frames[0].seats.b.deckCount).toBe(3);
    // What is left of his deck is said beside him, and only ever goes down.
    const left = frames.map((frame) => frame.seats.b.deckCount);
    expect(left).toEqual([...left].sort((x, y) => y - x));
  });

  it('still walks a stored Pub Brawl night that has no house walk', () => {
    expect(logProblem({
      v: ENGINE_VERSION, seed: 1, a: [1], b: [1], names: ['A', 'B'], intents: [],
    })).toBeNull();
  });
});
