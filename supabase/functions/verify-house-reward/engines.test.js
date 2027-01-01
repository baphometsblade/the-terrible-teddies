// @vitest-environment node
// The function as written, with the database and the remote imports replaced
// (the pattern is _shared/pvp.test.js): there is no Deno in CI, and which house
// engine a deal is stamped with, and which one a ticket is then replayed on, is
// decided in this file's subject.
import { BEAR_MOVES } from '../../../src/data/bearMoves.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyHouseIntent, actionProofHash, createHouseFight } from '../../../src/lib/houseBattle.js';
import { rewardCatalog } from '../../../src/lib/houseCards.js';
import { HOUSE_STARTER_IDS, lookupCards } from '../../../src/lib/houseDeal.js';
import { HOUSE_ENGINES } from '../../../src/lib/houseEngine.js';
import { MODIFIERS } from '../../../src/lib/dailyFight.js';

const fake = vi.hoisted(() => {
  globalThis.Deno = { env: { get: () => undefined } };
  const world = { handler: null, tables: {}, rpc: {}, calls: [] };
  const client = {
    rpc(name, args) {
      world.calls.push({ name, args });
      const answer = world.rpc[name];
      return Promise.resolve(answer ? { data: answer(args), error: null } : { data: null, error: { message: `unscripted ${name}` } });
    },
    from(table) {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: world.tables[table] ?? null, error: null }),
        then: (resolve, reject) => Promise.resolve({ data: [], error: null }).then(resolve, reject),
      };
      return query;
    },
  };
  return { world, client };
});

vi.mock('https://deno.land/std@0.168.0/http/server.ts', () => ({ serve: (handler) => { fake.world.handler = handler; } }));
vi.mock('https://esm.sh/@supabase/supabase-js@2.104.1', () => ({ createClient: () => fake.client }));
vi.mock('../_shared/jwt.ts', () => ({ userIdFromAuth: async () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }));
vi.mock('../_shared/sentry.ts', () => ({ captureEdgeError: () => {} }));

const { world } = fake;
const TICKET = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const MATCH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SEED = 77;
const GHOST = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const catalog = rewardCatalog();

const ask = async (body) => {
  const answer = await world.handler(new Request('http://localhost/verify-house-reward', {
    method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body),
  }));
  return answer.json();
};
const issue = (input) => ask({ op: 'issue', player_ids: HOUSE_STARTER_IDS, ...input });

const dealt = (deal) => createHouseFight({
  seed: SEED,
  playerCards: lookupCards(catalog, deal.player_ids),
  opponentCards: lookupCards(catalog, deal.opponent_ids),
  difficulty: deal.difficulty,
  ruleId: deal.rule,
  nightly: MODIFIERS.find((row) => row.id === deal.modifier) || null,
  engine: deal.engine,
});

// What the page plays: the fight of a locked deal, conceded on its third turn.
function played(deal) {
  let state = dealt(deal);
  for (const intent of [{ t: 'mulligan', toss: [] }, { t: 'end' }, { t: 'end' }, { t: 'concede' }]) {
    state = applyHouseIntent(state, intent).state;
  }
  return state;
}

beforeAll(async () => {
  await import('./index.ts');
});

beforeEach(() => {
  world.calls = [];
  world.tables = { ladder_matches: { id: MATCH, deck: GHOST, status: 'open' } };
  world.rpc = {
    issue_reward_ticket: ({ p_kind }) => ({ ok: true, ticket_id: TICKET, seed: SEED, kind: p_kind }),
    lock_reward_deal: ({ p_deal }) => ({ ok: true, ticket_id: TICKET, seed: SEED, deal: p_deal }),
    apply_verified_house_reward: (args) => ({ ok: true, won: args.p_won }),
  };
});

const KINDS = [
  ['a house fight', { kind: 'house', difficulty: 'easy' }],
  ['a ladder fight', { kind: 'ladder', match_id: MATCH }],
];

describe.each(KINDS)('the engine %s is stamped with', (_name, input) => {
  it('is the highest one the page and the function both know', async () => {
    expect((await issue({ ...input, engines: [...HOUSE_ENGINES] })).deal.engine).toBe(5);
    expect((await issue({ ...input, engines: [...HOUSE_ENGINES, 6] })).deal.engine).toBe(5);
    expect((await issue({ ...input, engines: [1, 2, 3] })).deal.engine).toBe(3);
    expect((await issue({ ...input, engines: [1, 2] })).deal.engine).toBe(2);
  });

  it('is 2 for a tab opened before pages named any', async () => {
    expect((await issue(input)).deal.engine).toBe(2);
  });

  // issue_reward_ticket hands back an open ticket from the last 15 seconds,
  // and an old tab beside a new one would play its deal on another table.
  it('is not handed on to a page that cannot play it', async () => {
    const newer = await issue({ ...input, engines: [...HOUSE_ENGINES] });
    world.rpc.issue_reward_ticket = () => newer;
    expect(await issue(input)).toEqual({ ok: false, reason: 'engine' });
    expect(await issue({ ...input, engines: [...HOUSE_ENGINES] })).toEqual(newer);
  });

  it.each([2, 3, 4, 5])('is the one its ticket is replayed on, version %i', async (engine) => {
    const { deal } = await issue({ ...input, engines: HOUSE_ENGINES.filter((known) => known <= engine) });
    expect(deal.engine).toBe(engine);
    const fight = played(deal);
    world.tables.reward_tickets = { id: TICKET, kind: input.kind, seed: SEED, deal };
    expect(await ask({ op: 'verify', ticket_id: TICKET, actions: fight.actions })).toEqual({ ok: true, won: false });
    expect(world.calls.at(-1)).toMatchObject({
      name: 'apply_verified_house_reward',
      args: { p_hash: actionProofHash(fight.actions), p_damage: fight.stats.damageDealt, p_healing: fight.stats.healingDone, p_cards: fight.stats.cardsPlayed },
    });
  });
});

describe("a bear's own move in a fight the server pays", () => {
  // Everything that can be played or pressed is, until a bear has done its move.
  const pressing = (deal) => {
    let state = applyHouseIntent(dealt(deal), { t: 'mulligan', toss: [] }).state;
    const tryAll = (t, cards) => cards.forEach((card) => {
      const step = applyHouseIntent(state, { t, i: card.instanceId });
      if (step.ok) state = step.state;
    });
    for (let turn = 0; turn < 12 && !state.actions.some((row) => row.t === 'move'); turn += 1) {
      tryAll('play', state.player.hand);
      tryAll('move', state.player.field);
      state = applyHouseIntent(state, { t: 'end' }).state;
    }
    return applyHouseIntent(state, { t: 'concede' }).state;
  };
  // Ten bears with a move to press, so that one is pressed whatever is drawn.
  const PRESSERS = Object.entries(BEAR_MOVES).filter(([id, move]) => move.cost && Number(id) <= 60).map(([id]) => Number(id)).slice(0, 10);

  it('is walked again from the log, and is refused where the rules would refuse it', async () => {
    world.tables.player_saves = { save: { ownedCards: PRESSERS } };
    const { deal } = await issue({ kind: 'house', difficulty: 'easy', player_ids: PRESSERS, engines: [...HOUSE_ENGINES] });
    const fight = pressing(deal);
    expect(fight.actions.some((row) => row.t === 'move')).toBe(true);
    world.tables.reward_tickets = { id: TICKET, kind: 'house', seed: SEED, deal };
    expect(await ask({ op: 'verify', ticket_id: TICKET, actions: fight.actions })).toEqual({ ok: true, won: false });
    expect(world.calls.at(-1).args).toMatchObject({
      p_hash: actionProofHash(fight.actions), p_damage: fight.stats.damageDealt, p_healing: fight.stats.healingDone,
    });
    const at = fight.actions.findIndex((row) => row.t === 'move');
    const twice = [...fight.actions.slice(0, at + 1), fight.actions[at], ...fight.actions.slice(at + 1)];
    expect(await ask({ op: 'verify', ticket_id: TICKET, actions: twice })).toMatchObject({ ok: false });
  });
});
