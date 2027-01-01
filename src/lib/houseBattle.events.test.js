import { describe, expect, it } from 'vitest';
import { hashString } from '@/lib/combat/rng';
import { fuzzFight } from '@/lib/houseFuzz';
import { HOUSE_ENGINES } from '@/lib/houseEngine';
import { MULLIGAN_LOOK, MULLIGAN_MAX_COST } from '@/lib/mulligan';
import { applyHouseIntent, createHouseFight, houseHash, HOUSE_MAX_TURNS } from '@/lib/houseBattle';

// 240 fights on each version of the table, twenty to a line, hashed at every
// state from the deal to the end. The figures for 1 and 2 were taken from the
// engine as it was before it could say what happened, those for 3 and 4 when they
// went live, and a ticket in flight is replayed by
// whichever copy the server was deployed with. So a line that moves here is a
// fight the server would now walk to another end: that is a new
// HOUSE_ENGINE_VERSION, never a new figure in this table.
const GOLDEN = {
  1: ['ae8f9c43', 'c531c210', '8b5f266a', 'f97bdf1', 'a09fac25', '71e73db8', 'ad3e910a', '9395187b', '4a90a214', '1d0eb02a', 'a7832d84', '31dee8e8'],
  2: ['d748dadd', '115c3a4b', '9db5a58b', '3ac6b887', '9ef4ad33', '905de8c4', '8b6d921b', 'd353d7ad', 'c3165121', 'b2144856', '14343710', '17630ebb'],
  3: ['f7d66392', '115c3a4b', '22b919b', '52b2e65d', '984a034a', 'bcd374b4', '2d0219de', 'a83b48a1', 'c3165121', '45be755', 'ed914035', '9ea122cf'],
  4: ['ac27a027', '881f7a39', '8fc0e052', 'f7721c73', '8d2cd394', '9561dd9', '7c95334', '67fae69d', '88d4b9fa', '51ffacfc', '303800fb', 'd586e132'],
  5: ['5c8179bb', '47b511b4', '1a8ed6f', '360f3a91', '1596ea36', 'd30b0dcc', 'dc600b45', 'fafb170b', '40b6f969', '7b7ccf80', '65407d65', 'c37f3766'],
};
const blockOf = (block, engine, record) => {
  const rows = [];
  for (let i = 1; i <= 20; i += 1) rows.push(...fuzzFight(block * 20 + i, { engine, record }).hashes);
  return hashString(rows.join());
};

describe('the engine answers as it always did', () => {
  it('has figures for every version it can play', () => {
    expect(Object.keys(GOLDEN).map(Number)).toEqual(HOUSE_ENGINES);
  });

  it.each(HOUSE_ENGINES)('on engine %i, asked for its events or not', (engine) => {
    expect(GOLDEN[engine].map((_, block) => blockOf(block, engine, false))).toEqual(GOLDEN[engine]);
    expect(GOLDEN[engine].map((_, block) => blockOf(block, engine, true))).toEqual(GOLDEN[engine]);
  });
});

const tableOf = (state) => ({
  playerHp: state.player.hp,
  opponentHp: state.opponent.hp,
  playerField: state.player.field,
  opponentField: state.opponent.field,
});

const sumOf = (did, op) => did.filter((row) => row.op === op).reduce((sum, row) => sum + row.n, 0);

/** What an event says it took off or put on each face. */
const swing = (event, before) => {
  const away = { player: 'opponentHp', opponent: 'playerHp' }[event.side];
  const own = { player: 'playerHp', opponent: 'opponentHp' }[event.side];
  const off = (meter, amount) => ({ [meter]: -Math.min(before[meter], amount) });
  switch (event.kind) {
    case 'fatigue': return off(own, event.amount);
    case 'tab': return off(own, event.paid);
    case 'mend':
    case 'tip': return { [own]: event.healed };
    case 'special': return { [own]: event.result?.healed || event.plain?.healed || 0 };
    case 'hit': return off(away, event.overkill);
    case 'face': return off(away, event.dmg);
    case 'trap': return off(own, event.damage);
    case 'move': return {
      ...off(away, sumOf(event.did, 'face')),
      ...(sumOf(event.did, 'heal') ? { [own]: sumOf(event.did, 'heal') } : {}),
    };
    case 'play': return event.arrival
      ? { ...off(away, event.arrival.damage), [own]: event.arrival.healing } : {};
    default: return {};
  }
};

describe('what the engine says happened', () => {
  const steps = [];
  for (const engine of HOUSE_ENGINES) {
    for (let seed = 1; seed <= 60; seed += 1) {
      fuzzFight(seed, {
        engine,
        record: true,
        onStep: ({ before, intent, step, events }) => steps.push({ where: `${engine}/${seed}/${intent.t}`, before, intent, step, events }),
      });
    }
  }

  it('starts from the table that was there and ends on the one the state holds', () => {
    for (const { where, step, events } of steps) {
      expect(events.length, where).toBeGreaterThan(0);
      expect(events.at(-1).table, where).toEqual(tableOf(step.state));
    }
  });

  it('moves each health bar by exactly the number it gives', () => {
    const seen = new Set();
    for (const { where, before, events } of steps) {
      let table = tableOf(before);
      for (const event of events) {
        const moved = swing(event, table);
        const label = `${where} ${event.side} ${event.kind}`;
        expect(event.table.playerHp - table.playerHp, label).toBe(moved.playerHp || 0);
        expect(event.table.opponentHp - table.opponentHp, label).toBe(moved.opponentHp || 0);
        table = event.table;
        seen.add(`${event.side || 'both'} ${event.kind}`);
      }
    }
    // Everything a fight can hold was in the sixty, on both sides of the table.
    for (const kind of [
      'player play', 'opponent play', 'player hit', 'opponent hit', 'player face', 'opponent face', 'player trap',
      'opponent trap', 'player special', 'opponent special', 'player fatigue', 'opponent fatigue', 'player tab',
      'player tip', 'opponent tip', 'opponent mend', 'opponent spent', 'player spent', 'player rally', 'player draw', 'opponent hold',
      'player move', 'opponent move',
    ]) expect(seen, kind).toContain(kind);
  });

  it('takes from the bear it names what it says it took', () => {
    for (const { where, before, events } of steps) {
      let table = tableOf(before);
      for (const event of events) {
        if (event.kind === 'hit') {
          const field = event.side === 'player' ? 'opponentField' : 'playerField';
          const was = table[field].find((card) => card.instanceId === event.target.instanceId);
          const is = event.table[field].find((card) => card.instanceId === event.target.instanceId);
          expect(was, where).toBeDefined();
          expect((was.currentHp ?? was.defense) - (event.dmg - event.overkill), where).toBe(is ? is.currentHp : 0);
          expect(Boolean(is), where).toBe(Boolean(event.survivor));
        }
        table = event.table;
      }
    }
  });

  it('adds up to the totals the challenges are paid on', () => {
    // From the moment the hand is kept: the deal has no numbers.
    for (const { where, before, step, events } of steps) {
      const total = { damageDealt: 0, damageTaken: 0, healingDone: 0 };
      let table = tableOf(before);
      for (const event of events) {
        const mine = event.side === 'player';
        const taken = table.playerHp - event.table.playerHp;
        const given = table.opponentHp - event.table.opponentHp;
        if (event.kind === 'fatigue') total[mine ? 'damageTaken' : 'damageDealt'] += mine ? taken : given;
        if (event.kind === 'hit') total[mine ? 'damageDealt' : 'damageTaken'] += mine ? event.dmg : event.overkill;
        if (event.kind === 'face') total[mine ? 'damageDealt' : 'damageTaken'] += event.dmg;
        if (event.kind === 'trap') total[mine ? 'damageTaken' : 'damageDealt'] += event.damage;
        if (event.kind === 'move') {
          // A bear's own move counts what it took off the other bears as well as
          // the face, as a swing does; what is taken off you is the face alone.
          total[mine ? 'damageDealt' : 'damageTaken'] += sumOf(event.did, 'face');
          if (mine) total.damageDealt += event.did.filter((row) => row.op === 'dmg').flatMap((row) => row.to).reduce((sum, row) => sum + row.n, 0);
        }
        if (event.kind === 'play') total[mine ? 'damageDealt' : 'damageTaken'] += event.arrival?.damage || 0;
        if (mine) total.healingDone += Math.max(0, -taken);
        table = event.table;
      }
      const now = step.state.stats;
      expect({
        damageDealt: now.damageDealt - before.stats.damageDealt,
        damageTaken: now.damageTaken - before.stats.damageTaken,
        healingDone: now.healingDone - before.stats.healingDone,
      }, where).toEqual(total);
    }
  });

  it('says how many cards the other side threw back', () => {
    const deal = (cost) => {
      const events = [];
      const card = { id: 1, name: 'Bear', type: 'action', ability: 'none', attack: 1, defense: 1, cost };
      createHouseFight({ seed: 3, playerCards: [card], opponentCards: Array(8).fill(card), events });
      return events.map(({ kind, side, tossed }) => ({ kind, side, tossed }));
    };
    expect(deal(MULLIGAN_MAX_COST)).toEqual([{ kind: 'mulligan', side: 'opponent', tossed: 0 }]);
    expect(deal(MULLIGAN_MAX_COST + 1)).toEqual([{ kind: 'mulligan', side: 'opponent', tossed: MULLIGAN_LOOK }]);
  });

  it('says when the house has had enough, since nobody is at 0', () => {
    const card = { id: 1, name: 'Wall', type: 'action', ability: 'none', attack: 1, defense: 9, cost: 9 };
    let state = createHouseFight({ seed: 3, playerCards: Array(12).fill(card), opponentCards: Array(6).fill(card) });
    state = applyHouseIntent(state, { t: 'mulligan', toss: [] }).state;
    // The eightieth turn, with nothing on the table to end it sooner.
    state = { ...state, turn: HOUSE_MAX_TURNS, fatigueFromTurn: 999, opponent: { ...state.opponent, field: [], deck: [card] } };
    const events = [];
    const step = applyHouseIntent(state, { t: 'end' }, events);
    expect(step.state.winner).toBe('opponent');
    expect(step.state.player.hp).toBeGreaterThan(0);
    expect(events.at(-1)).toMatchObject({ kind: 'limit', turns: HOUSE_MAX_TURNS });
  });

  it('is not part of the fight: the same hash and the same state', () => {
    const setup = { seed: 5, playerCards: [], opponentCards: [] };
    expect(houseHash(createHouseFight({ ...setup, events: [] }))).toBe(houseHash(createHouseFight(setup)));
    const kept = applyHouseIntent(createHouseFight(setup), { t: 'mulligan', toss: [] }, []);
    expect(Object.keys(kept)).toEqual(['ok', 'state']);
    expect(kept.state).toEqual(applyHouseIntent(createHouseFight(setup), { t: 'mulligan', toss: [] }).state);
  });
});
