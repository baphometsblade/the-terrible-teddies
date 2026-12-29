import { describe, expect, it } from 'vitest';
import { COMBAT_CATALOG } from '../combat/catalog.js';
import { OPPONENT_GOONS } from '../../data/opponentRoster.js';
import { MODIFIERS } from '../dailyFight.js';
import { applyHouseIntent, createHouseFight, houseHash } from '../houseBattle.js';
import { HOUSE_ENGINE_VERSION, HOUSE_ENGINES } from '../houseEngine.js';
import { ENGINE_VERSION, logProblem, packHouseLog, playHouseLog, playLog } from './codec.js';
import { filmHouseLog } from './houseFilm.js';

const playerIds = COMBAT_CATALOG.slice(0, 8).map((card) => card.id);
const opponentIds = OPPONENT_GOONS.slice(0, 4).map((card) => card.id);

function dealt(seed = 11) {
  return {
    seed,
    engine: HOUSE_ENGINE_VERSION,
    deal: {
      player_ids: playerIds,
      opponent_ids: opponentIds,
      difficulty: 'easy',
      rule: 'standard',
      modifier: null,
    },
    names: ['Ada', 'Chuck'],
    kind: 'house',
  };
}

function playedActions(setup) {
  let state = createHouseFight(setup);
  const actions = [];
  const push = (intent) => {
    const step = applyHouseIntent(state, intent);
    expect(step.ok, step.reason).toBe(true);
    state = step.state;
    actions.push(intent);
  };
  push({ t: 'mulligan', toss: [] });
  const card = state.player.hand.find((row) => row.cost <= state.player.energy);
  if (card) push({ t: 'play', i: card.instanceId });
  if (state.phase !== 'over') push({ t: 'end' });
  return { actions, state };
}

describe('house fight replays', () => {
  // A night kept before a version went live is walked on the one it was dealt on.
  it.each(HOUSE_ENGINES.flatMap((engine) => [[engine, 'boss'], [engine, 'last-call']]))(
    'keeps a night dealt on version %i (%s) and walks it back',
    (engine, modifier) => {
      const night = { ...dealt(21), engine };
      night.deal = { ...night.deal, modifier };
      const setup = {
        seed: night.seed,
        playerCards: playerIds.map((id) => COMBAT_CATALOG.find((card) => card.id === id)),
        opponentCards: opponentIds.map((id) => OPPONENT_GOONS.find((card) => card.id === id)),
        difficulty: 'easy',
        ruleId: 'standard',
        nightly: MODIFIERS.find((row) => row.id === modifier),
        engine,
      };
      const played = playedActions(setup);
      const log = packHouseLog({ ...night, actions: played.actions });
      expect(log).toMatchObject({ engine, hash: houseHash(played.state) });
      expect(logProblem(log)).toBeNull();
      expect(playHouseLog(log)).toMatchObject({ ok: true, hash: log.hash });
    },
  );

  it('says incompatible for a version nobody here can walk', () => {
    const log = packHouseLog({ ...dealt(), actions: [{ t: 'mulligan', toss: [] }] });
    expect(logProblem({ ...log, engine: Math.max(...HOUSE_ENGINES) + 1 })).toBe('incompatible');
  });

  it('packs a dealt fight and walks it back to the same hash and health', () => {
    const night = dealt();
    const setup = {
      seed: night.seed,
      playerCards: playerIds.map((id) => COMBAT_CATALOG.find((card) => card.id === id)),
      opponentCards: opponentIds.map((id) => OPPONENT_GOONS.find((card) => card.id === id)),
      difficulty: 'easy',
      ruleId: 'standard',
      engine: HOUSE_ENGINE_VERSION,
    };
    const played = playedActions(setup);
    const log = packHouseLog({ ...night, actions: played.actions });
    expect(log).not.toBeNull();
    expect(log.v).toBe(ENGINE_VERSION);
    expect(log.walk).toBe('house');
    expect(log.hash).toBe(houseHash(played.state));
    expect(logProblem(log)).toBeNull();
    const walked = playLog(log);
    expect(walked.ok).toBe(true);
    expect(walked.hash).toBe(log.hash);
    // The walk is the server's too, and carries no pictures. The page's film of
    // it has at least one for the deal and one for every move, and ends where
    // the fight did.
    const { frames } = filmHouseLog(log);
    expect(frames.length).toBeGreaterThan(played.actions.length);
    const last = frames[frames.length - 1];
    expect(last.seats.a.health).toBe(played.state.player.hp);
    expect(last.seats.b.health).toBe(played.state.opponent.hp);
    expect(last.seats.a.hand.length).toBe(played.state.player.hand.length);
  });

  it('refuses a house log the catalog cannot deal, and a forged hash', () => {
    const night = dealt();
    const setup = {
      seed: night.seed,
      playerCards: playerIds.map((id) => COMBAT_CATALOG.find((card) => card.id === id)),
      opponentCards: opponentIds.map((id) => OPPONENT_GOONS.find((card) => card.id === id)),
      difficulty: 'easy',
      ruleId: 'standard',
      engine: HOUSE_ENGINE_VERSION,
    };
    const played = playedActions(setup);
    const log = packHouseLog({ ...night, actions: played.actions });
    expect(playHouseLog({ ...log, hash: 'not-the-hash' }).error).toBe('hash');
    expect(logProblem({ ...log, deal: { ...log.deal, opponent_ids: ['no-such-card'] } })).toBeNull();
    expect(playHouseLog({ ...log, deal: { ...log.deal, opponent_ids: ['no-such-card'] } }).error).toBe('deck');
    expect(logProblem({ ...log, walk: 'house', actions: [{ t: 'explode' }] })).toBe('bad');
  });

  it('still walks a Pub Brawl night that has no house walk', () => {
    expect(logProblem({ v: ENGINE_VERSION, seed: 1, a: [1], b: [1], names: ['A', 'B'], intents: [] })).toBeNull();
  });
});
