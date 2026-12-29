// @vitest-environment node
// The handler as written, with `serve` handing it over and the database, the
// token check and the reporter replaced, as in _shared/pvp.test.js. The deal
// and the replay are the real ones. What a fault looks like to the player and
// to the owner is decided in the handler, so this is the gate that covers it.
import {
  afterEach, beforeAll, beforeEach, describe, expect, it, vi,
} from 'vitest';
import { HOUSE_STARTER_IDS } from '../../../src/lib/houseDeal.js';

const fake = vi.hoisted(() => {
  globalThis.Deno = { env: { get: (name) => (name === 'ALLOWED_ORIGIN' ? 'https://bar.test' : undefined) } };
  const world = { handler: null, tables: {}, answers: {}, calls: [], reported: [], user: null };
  const read = (table) => {
    const answer = async () => world.tables[table] ?? { data: null, error: { message: `unscripted ${table}` } };
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: answer,
      then: (resolve, reject) => answer().then(resolve, reject),
    };
    return query;
  };
  const client = {
    from: read,
    rpc: async (name, args) => {
      world.calls.push({ name, args });
      const answer = world.answers[name];
      return answer ? answer(args) : { data: null, error: { message: `unscripted ${name}` } };
    },
  };
  return { world, client };
});

vi.mock('https://deno.land/std@0.168.0/http/server.ts', () => ({ serve: (handler) => { fake.world.handler = handler; } }));
vi.mock('https://esm.sh/@supabase/supabase-js@2.104.1', () => ({ createClient: () => fake.client }));
vi.mock('../_shared/jwt.ts', () => ({ userIdFromAuth: async () => fake.world.user() }));
vi.mock('../_shared/sentry.ts', () => ({
  captureEdgeError: (error, fn) => fake.world.reported.push({ message: error?.message, fn }),
}));

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TICKET = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const issue = { op: 'issue', player_ids: [...HOUSE_STARTER_IDS], difficulty: 'easy' };

async function post(body) {
  const res = await fake.world.handler(new Request('http://edge/verify-house-reward', {
    method: 'POST',
    headers: { Authorization: 'Bearer any', Origin: 'https://bar.test' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
  // Without this header the browser keeps every answer from the page.
  expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://bar.test');
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => { await import('./index.ts'); });

beforeEach(() => {
  Object.assign(fake.world, {
    user: () => USER,
    tables: {
      card_seasons: { data: [], error: null },
      player_saves: { data: null, error: null },
    },
    answers: {
      issue_reward_ticket: () => ({ data: { ticket_id: TICKET, seed: 7 }, error: null }),
      lock_reward_deal: ({ p_deal }) => ({ data: { ok: true, ticket_id: TICKET, seed: 7, deal: p_deal }, error: null }),
    },
    calls: [],
    reported: [],
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('a body that is not a request', () => {
  it.each(['null', '[]', '7', '"x"', 'true'])('%s is a 400 the page can read, and nothing is asked of the database', async (text) => {
    expect(await post(text)).toEqual({ status: 400, body: { ok: false, reason: 'bad' } });
    expect(fake.world.calls).toEqual([]);
    expect(fake.world.reported).toEqual([]);
  });

  it('text that is not JSON is told apart, as it was', async () => {
    expect(await post('{')).toEqual({ status: 400, body: { ok: false, reason: 'body' } });
  });
});

describe('whose cards are on the table', () => {
  // Card 2 is not one of the house's own ten, so the save has to vouch for it.
  const extra = { ...issue, player_ids: [...HOUSE_STARTER_IDS.slice(1), 2] };

  it('deals the house\'s own ten to an account with no save', async () => {
    const dealt = await post(issue);
    expect(dealt).toMatchObject({ status: 200, body: { ok: true, ticket_id: TICKET } });
    expect(dealt.body.deal.opponent_ids.length).toBeGreaterThan(0);
  });

  it('takes a card the save names, and refuses one it does not', async () => {
    fake.world.tables.player_saves = { data: { save: { ownedCards: [2] } }, error: null };
    expect((await post(extra)).body.ok).toBe(true);
    fake.world.tables.player_saves = { data: { save: { ownedCards: [] } }, error: null };
    expect(await post(extra)).toEqual({ status: 200, body: { ok: false, reason: 'deck' } });
    expect(fake.world.reported).toEqual([]);
  });

  it('does not call a save it could not read a deck it will not have', async () => {
    fake.world.tables.player_saves = { data: null, error: { message: 'canceling statement due to statement timeout' } };
    expect(await post(extra)).toEqual({ status: 503, body: { ok: false, reason: 'server' } });
    // No ticket: the one it would have closed may still be waiting for its pay.
    expect(fake.world.calls).toEqual([]);
    expect(fake.world.reported).toEqual([{
      message: 'player_saves: canceling statement due to statement timeout', fn: 'verify-house-reward',
    }]);
  });
});

describe('a fault nobody caught', () => {
  const failed = { status: 503, body: { ok: false, reason: 'server' } };

  it('is answered to the page and reported', async () => {
    fake.world.answers.issue_reward_ticket = () => { throw new TypeError('error sending request'); };
    expect(await post(issue)).toEqual(failed);
    expect(fake.world.reported).toEqual([{ message: 'error sending request', fn: 'verify-house-reward' }]);
  });

  it('includes a caller nobody could check, who is not signed out', async () => {
    fake.world.user = () => { throw new Error('auth server gave no answer (503)'); };
    expect(await post(issue)).toEqual(failed);
    fake.world.user = () => null;
    expect(await post(issue)).toEqual({ status: 401, body: { ok: false, reason: 'auth' } });
  });
});
