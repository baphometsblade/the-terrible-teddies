// @vitest-environment node
// The issue half of verify-house-reward, run as written against a database that
// keeps tickets the way issue_reward_ticket does: the one opened in the last 15
// seconds is handed back, locked deal and all, for as long as it is open and of
// the kind asked for. There is no Deno in CI, so this is the gate that covers
// which fight the player is given.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const world = { handler: null, tickets: [], matches: [], closes: true };
  globalThis.Deno = { env: { get: () => undefined } };
  const row = (value) => {
    const query = { select: () => query, eq: (col, v) => { query.id ??= v; return query; } };
    query.maybeSingle = async () => ({ data: value(query.id) ?? null, error: null });
    query.then = (resolve) => resolve({ data: [], error: null });
    return query;
  };
  const client = {
    from: (table) => row((id) => (table === 'ladder_matches' ? world.matches.find((match) => match.id === id) : null)),
    async rpc(name, args) {
      const { tickets } = world;
      const last = tickets.at(-1);
      if (name === 'issue_reward_ticket') {
        if (last?.open && last.kind === args.p_kind) {
          return { data: { ok: true, ticket_id: last.id, kind: last.kind, seed: last.seed, deal: last.deal, replay: true }, error: null };
        }
        if (last) last.open = false;
        const ticket = { id: `t${tickets.length + 1}`, kind: args.p_kind, seed: 7, deal: null, open: true };
        tickets.push(ticket);
        return { data: { ok: true, ticket_id: ticket.id, kind: ticket.kind, seed: 7, deal: null, replay: false }, error: null };
      }
      if (name === 'close_reward_ticket') {
        if (!world.closes) return { data: null, error: { message: 'gone' } };
        tickets.find((ticket) => ticket.id === args.p_ticket).open = false;
        return { data: { ok: true }, error: null };
      }
      if (name === 'lock_reward_deal') {
        const ticket = tickets.find((kept) => kept.id === args.p_ticket);
        ticket.deal = args.p_deal;
        return { data: { ok: true, ticket_id: ticket.id, kind: ticket.kind, seed: ticket.seed, deal: ticket.deal }, error: null };
      }
      throw new Error(`unscripted ${name}`);
    },
  };
  return { world, client };
});

vi.mock('https://deno.land/std@0.168.0/http/server.ts', () => ({ serve: (handler) => { fake.world.handler = handler; } }));
vi.mock('https://esm.sh/@supabase/supabase-js@2.104.1', () => ({ createClient: () => fake.client }));
vi.mock('../_shared/jwt.ts', () => ({ userIdFromAuth: async () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }));
vi.mock('../_shared/sentry.ts', () => ({ captureEdgeError: () => {} }));

const { world } = fake;
const STARTERS = [1, 6, 30, 40, 9, 8, 7, 41, 13, 11];
const HOUSE = { op: 'issue', kind: 'house', player_ids: STARTERS, difficulty: 'easy', rule: 'standard', nightly: null };
const tonight = () => {
  const now = new Date();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${m}-${d}`;
};
const FIRST = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const SECOND = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const LADDER = { op: 'issue', kind: 'ladder', player_ids: STARTERS, match_id: FIRST };

async function ask(body) {
  const res = await world.handler(new Request('http://edge/verify-house-reward', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
    body: JSON.stringify(body),
  }));
  return res.json();
}

beforeAll(() => import('./index.ts'));
beforeEach(() => {
  world.tickets = [];
  world.closes = true;
  world.matches = [FIRST, SECOND].map((id) => ({ id, status: 'open', deck: [...STARTERS] }));
});

describe('a fight asked for within 15 seconds of another', () => {
  it('is the same fight when the same one is asked for', async () => {
    const first = await ask(HOUSE);
    const again = await ask(HOUSE);
    expect(again).toMatchObject({ ticket_id: first.ticket_id, seed: first.seed, deal: first.deal });
    await expect(ask(LADDER)).resolves.toMatchObject({ ticket_id: 't2' });
    await expect(ask(LADDER)).resolves.toMatchObject({ ticket_id: 't2' });
  });

  // A Nightly opened straight after a house fight was dealt that fight, with a
  // plain crew and none of the night's rule.
  it.each([
    ['the Nightly', { nightly: tonight() }, (deal) => expect(deal).toMatchObject({ nightly: tonight(), modifier: expect.any(String) })],
    ['another difficulty', { difficulty: 'hard' }, (deal) => expect(deal.difficulty).toBe('hard')],
    ['another house rule', { rule: 'openBar' }, (deal) => expect(deal.rule).toBe('openBar')],
    ['another deck', { player_ids: STARTERS.slice(1) }, (deal) => expect(deal.player_ids).toEqual(STARTERS.slice(1))],
  ])('is dealt afresh when it is %s', async (_what, change, holds) => {
    await ask(HOUSE);
    const next = await ask({ ...HOUSE, ...change });
    expect(next.ticket_id).toBe('t2');
    holds(next.deal);
    expect(world.tickets.map((ticket) => ticket.open)).toEqual([false, true]);
  });

  it('is dealt afresh when it is another brawl', async () => {
    await ask(LADDER);
    await expect(ask({ ...LADDER, match_id: SECOND })).resolves.toMatchObject({ ticket_id: 't2', deal: { match_id: SECOND } });
  });

  it('is not dealt at all when the other ticket will not close', async () => {
    await ask(HOUSE);
    world.closes = false;
    await expect(ask({ ...HOUSE, difficulty: 'hard' })).resolves.toEqual({ ok: false, reason: 'issue' });
  });
});
