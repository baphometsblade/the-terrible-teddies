// @vitest-environment node
// The function as written, with the database and the remote imports replaced
// (the pattern is _shared/pvp.test.js): there is no Deno in CI, and which house
// engine a deal is stamped with, and which one a ticket is then replayed on, is
// decided in this file's subject.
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

// What the page plays: the fight of a locked deal, conceded on its third turn.
function played(deal) {
  let state = createHouseFight({
    seed: SEED,
    playerCards: lookupCards(catalog, deal.player_ids),
    opponentCards: lookupCards(catalog, deal.opponent_ids),
    difficulty: deal.difficulty,
    ruleId: deal.rule,
    nightly: MODIFIERS.find((row) => row.id === deal.modifier) || null,
    engine: deal.engine,
  });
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
    expect((await issue({ ...input, engines: [...HOUSE_ENGINES] })).deal.engine).toBe(3);
    expect((await issue({ ...input, engines: [...HOUSE_ENGINES, 4] })).deal.engine).toBe(3);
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

  it.each([2, 3])('is the one its ticket is replayed on, version %i', async (engine) => {
    const { deal } = await issue({ ...input, engines: HOUSE_ENGINES.filter((known) => known <= engine) });
    expect(deal.engine).toBe(engine);
    const fight = played(deal);
    world.tables.reward_tickets = { id: TICKET, kind: input.kind, seed: SEED, deal };
    expect(await ask({ op: 'verify', ticket_id: TICKET, actions: fight.actions })).toEqual({ ok: true, won: false });
    expect(world.calls.at(-1)).toMatchObject({
      name: 'apply_verified_house_reward',
      args: { p_hash: actionProofHash(fight.actions), p_damage: fight.stats.damageDealt, p_healing: fight.stats.healingDone },
    });
  });
});
