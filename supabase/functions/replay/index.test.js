// @vitest-environment node
// The handler as written, with `serve` handing it over and the database, the
// token check and the reporter replaced, as in verify-house-reward. What a save
// goes through is guards.test.js; this is who has to be known for what.
import {
  afterEach, beforeAll, beforeEach, describe, expect, it, vi,
} from 'vitest';

const fake = vi.hoisted(() => {
  globalThis.Deno = { env: { get: (name) => (name === 'ALLOWED_ORIGIN' ? 'https://bar.test' : undefined) } };
  const world = { handler: null, calls: [], user: null };
  const client = {
    rpc: async (name, args) => {
      world.calls.push({ name, args });
      if (name === 'lookup_visitor') return { data: true, error: null };
      return { data: { ok: true, name }, error: null };
    },
  };
  return { world, client };
});

vi.mock('https://deno.land/std@0.168.0/http/server.ts', () => ({ serve: (handler) => { fake.world.handler = handler; } }));
vi.mock('https://esm.sh/@supabase/supabase-js@2.104.1', () => ({ createClient: () => fake.client }));
vi.mock('../_shared/jwt.ts', () => ({ userIdFromAuth: async () => fake.world.user() }));
vi.mock('../_shared/sentry.ts', () => ({ captureEdgeError: () => {} }));

const post = async (body) => {
  const res = await fake.world.handler(new Request('http://edge/replay', {
    method: 'POST',
    headers: { Authorization: 'Bearer any', Origin: 'https://bar.test' },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json(), origin: res.headers.get('Access-Control-Allow-Origin') };
};
const nobodyCanSay = () => { throw new Error('auth server gave no answer (503)'); };

beforeAll(async () => { await import('./index.ts'); });
beforeEach(() => {
  Object.assign(fake.world, { calls: [], user: nobodyCanSay });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('a token nobody can check', () => {
  // The database reads the token itself for everything but a save.
  it.each([
    [{ op: 'open', code: 'abc' }, 'replay_open'],
    [{ op: 'mine' }, 'replay_mine'],
    [{ op: 'for-match', matchId: 'm-1' }, 'replay_for_match'],
  ])('does not stand between a viewer and a tape: %o', async (body, name) => {
    expect(await post(body)).toEqual({ status: 200, body: { ok: true, name }, origin: 'https://bar.test' });
  });

  it('is a fault of the bar\'s for a save, not a player signed out', async () => {
    expect(await post({ op: 'save', log: {} })).toEqual({
      status: 500, body: { ok: false, error: 'server' }, origin: 'https://bar.test',
    });
    expect(fake.world.calls).toEqual([]);
  });
});

it('paces a signed-out open on the visitor, then opens it as the house', async () => {
  fake.world.user = () => null;
  expect(await post({ op: 'open', code: 'abc' })).toMatchObject({ status: 200, body: { ok: true } });
  expect(fake.world.calls.map((call) => call.name)).toEqual(['lookup_visitor', 'replay_open_as']);
});

it('keeps no tape for a caller who is nobody', async () => {
  fake.world.user = () => null;
  expect(await post({ op: 'save', log: {} })).toMatchObject({ status: 401, body: { ok: false, error: 'auth' } });
  expect(fake.world.calls).toEqual([]);
});
