// @vitest-environment node
// The Pub Brawl handlers, run as written with the database and the three
// remote imports replaced. What the player is told, what is sent to the
// database and what goes to the error reporter is decided in this file's
// subject (pvp.ts) rather than in a pure module, so this is the only gate that
// covers it: there is no Deno in CI.
//
// The database is a table of scripted answers by rpc name. A call nobody
// scripted answers with an error and lands in `reported`, so a handler that
// starts calling something new fails here instead of passing on a guess.
import {
  afterEach, beforeAll, beforeEach, describe, expect, it, vi,
} from 'vitest';
import { createMatch, pvpRules } from '../../../src/lib/combat/engine.js';
import { cardsFor } from '../../../src/lib/pvp/decks.js';
import { SERVER_LINE } from '../../../src/lib/pvp/lines.js';
import { QUEUE_HIDDEN_POLL_MS } from '../../../src/lib/pvp/timing.js';

const fake = vi.hoisted(() => {
  globalThis.Deno = { env: { get: () => undefined } };
  const world = { answers: {}, calls: [], reported: [] };
  const chain = () => {
    const query = {
      select: () => query,
      update: () => query,
      eq: () => query,
      order: () => query,
      then: (resolve, reject) => Promise.resolve({ data: [], error: null }).then(resolve, reject),
    };
    return query;
  };
  const client = {
    rpc(name, args) {
      world.calls.push({ name, args });
      const answer = world.answers[name];
      if (answer === undefined) {
        return Promise.resolve({ data: null, error: { message: `unscripted ${name}`, code: 'XX000' }, status: 500 });
      }
      const out = typeof answer === 'function' ? answer(args) : answer;
      if (out && out.__error) return Promise.resolve({ data: null, error: out.__error, status: out.status ?? 400 });
      return Promise.resolve({ data: out, error: null, status: 200 });
    },
    from: chain,
    auth: { admin: { getUserById: async () => ({ data: { user: { created_at: '2020-01-01T00:00:00Z' } }, error: null }) } },
  };
  return { world, client };
});

vi.mock('https://esm.sh/@supabase/supabase-js@2.104.1', () => ({ createClient: () => fake.client }));
vi.mock('./jwt.ts', () => ({
  userIdFromAuth: async () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  sameSecret: () => true,
}));
vi.mock('./sentry.ts', () => ({
  captureEdgeError: (error, fn) => fake.world.reported.push({ message: error?.message, fn }),
}));

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MATCH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ACTION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const DECK = [1, 2, 3, 4, 5, 6, 30, 31, 40, 41];

const failure = (message, code = '', status = 400) => ({ __error: { message, code }, status });
const callsTo = (name) => fake.world.calls.filter((call) => call.name === name);

// A match as pvp_load answers it, with every clock read off `now` so that what a
// handler decides never depends on the day the suite happens to run.
function loaded(over = {}, now = Date.now()) {
  const setup = {
    seed: 7, deckA: cardsFor(DECK), deckB: cardsFor(DECK), nameA: 'Alpha', nameB: 'Bravo', rules: pvpRules(null), first: 'a',
  };
  const state = createMatch(setup);
  const seen = new Date(now).toISOString();
  return {
    ok: true,
    id: MATCH,
    kind: 'ladder',
    status: 'active',
    version: state.version,
    state,
    setup,
    night: null,
    result: null,
    deadline: new Date(now + 60_000).toISOString(),
    grace_used: false,
    applied: false,
    players: [
      { user_id: A, seat: 'a', rating: 1000, name: 'Alpha', last_seen: seen },
      { user_id: B, seat: 'b', rating: 1000, name: 'Bravo', last_seen: seen },
    ],
    ...over,
  };
}

function post(body, kind) {
  return pvp.servePvp(new Request('http://edge/pvp', {
    method: 'POST', headers: { Authorization: 'Bearer any' }, body,
  }), kind);
}

let pvp;
beforeAll(async () => {
  pvp = await import('./pvp.ts');
});

beforeEach(() => {
  fake.world.answers = {
    // What fieldable reads about the player, as either version of it reads it.
    pvp_save_of: { ownedCards: DECK },
    open_card_pack: { seasons: [] },
    pvp_rating_of: 1000,
    pvp_rate: true,
  };
  fake.world.calls = [];
  fake.world.reported = [];
});

afterEach(() => vi.restoreAllMocks());

// A browser that is shutting down sends the leave a closing page asks for only
// if it need not ask permission first: tried in Chromium, none of eight went out
// without this and all eight did with it, the queue's own look having asked.
it('lets the browser remember its permission past the slowest look', async () => {
  const asked = await pvp.servePvp(new Request('http://edge/pvp', {
    method: 'OPTIONS', headers: { Origin: 'http://localhost:8080', 'Access-Control-Request-Method': 'POST' },
  }), 'queue');
  expect(asked.status).toBe(200);
  const seconds = Number(asked.headers.get('Access-Control-Max-Age'));
  expect(seconds * 1000).toBeGreaterThan(QUEUE_HIDDEN_POLL_MS);
  // Chromium's own ceiling is two hours, and a new header has to be heard of.
  expect(seconds).toBeLessThanOrEqual(7200);
});

describe('a body that is not a request', () => {
  it.each(['null', '[]', '7', '"x"', 'true', 'not json'])('%s is a 400 on every function and reaches no handler', async (text) => {
    for (const kind of ['queue', 'action', 'invite']) {
      const res = await post(text, kind);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: 'bad' });
    }
    expect(fake.world.calls).toEqual([]);
    expect(fake.world.reported).toEqual([]);
  });

  it('an empty object is still a request', async () => {
    fake.world.answers.pvp_queue_peek = { ok: true, status: 'idle' };
    const res = await post('{}', 'queue');
    expect(res.status).toBe(200);
    expect(callsTo('pvp_queue_peek')).toHaveLength(1);
  });
});

describe('a database failure', () => {
  it('tells the player one plain line and tells the reporter the real one', async () => {
    fake.world.answers.pvp_queue_peek = failure('relation "public.pvp_queue" does not exist', '42P01');
    const answer = await pvp.handleQueue(A, { op: 'status' });
    expect(answer).toEqual({ ok: false, error: 'server', message: SERVER_LINE });
    expect(JSON.stringify(answer)).not.toMatch(/relation|pvp_queue|42P01/);
    expect(fake.world.reported).toEqual([
      { message: 'relation "public.pvp_queue" does not exist', fn: 'pvp-rpc:pvp_queue_peek' },
    ]);
  });

  it('still lets through what the server wrote itself', async () => {
    const answer = await pvp.handleQueue(A, { op: 'join', deck: [1, 2, 3], name: 'Alpha' });
    expect(answer.error).toBe('deck');
    expect(answer.message).toMatch(/deck/i);
    expect(answer.message).not.toBe(SERVER_LINE);
    expect(fake.world.reported).toEqual([]);
  });

  it('answers a thrown error as a retryable 500 with nothing of it in the body', async () => {
    fake.world.answers.pvp_queue_peek = () => { throw new Error('socket hang up'); };
    const res = await post('{"op":"status"}', 'queue');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: 'server' });
    expect(fake.world.reported).toEqual([{ message: 'socket hang up', fn: 'pvp-queue' }]);
  });
});

describe('what a move is stored as', () => {
  const sent = (intent) => ({
    matchId: MATCH, actionId: ACTION, turn: 0, version: loaded().version, intent,
  });
  const script = () => {
    fake.world.answers.pvp_turn_open = () => loaded();
    fake.world.answers.pvp_rate = true;
    fake.world.answers.pvp_commit = { ok: true, settled: null };
  };

  it('is the engine\'s own fields and nothing the client added', async () => {
    script();
    const padded = JSON.parse(`{"type":"emote","tauntId":1,"pad":"${'x'.repeat(100_000)}","__proto__":{"admin":true},"deep":{"a":[1,2,{"b":"c"}]}}`);
    const answer = await pvp.handleAction(A, sent(padded));
    expect(answer.ok).toBe(true);
    const [commit] = callsTo('pvp_commit');
    expect(commit.args.p_body.intent).toEqual({ type: 'emote', tauntId: 1 });
    expect(JSON.stringify(commit.args.p_body.intent).length).toBeLessThan(100);
  });

  it.each([
    ['text', 'emote'],
    ['a list', [{ type: 'emote' }]],
    ['no type', { tauntId: 1 }],
    ['a type with capitals', { type: 'Emote', tauntId: 1 }],
    ['a type that is far too long', { type: 'x'.repeat(40) }],
    ['nothing', undefined],
    ['null', null],
  ])('refuses %s before it spends a trip on it', async (_name, intent) => {
    script();
    expect(await pvp.handleAction(A, sent(intent))).toEqual({ ok: false, error: 'illegal' });
    expect(fake.world.calls).toEqual([]);
  });

  it('lets a sync through with no intent at all', async () => {
    script();
    const answer = await pvp.handleAction(A, { op: 'sync', matchId: MATCH });
    expect(answer.ok).toBe(true);
    expect(callsTo('pvp_commit')).toEqual([]);
  });
});

describe('an emote\'s budget', () => {
  const emote = { matchId: MATCH, actionId: ACTION, turn: 0, version: undefined, intent: { type: 'emote', tauntId: 2 } };
  const script = (over = {}) => {
    const match = loaded(over);
    emote.version = match.version;
    fake.world.answers.pvp_turn_open = () => match;
    fake.world.answers.pvp_commit = { ok: true, settled: null };
  };

  it('asks the emote bucket for the player and refuses once it is spent', async () => {
    script();
    fake.world.answers.pvp_rate = false;
    expect(await pvp.handleAction(A, emote)).toEqual({ ok: false, error: 'slow' });
    expect(callsTo('pvp_rate').map((call) => call.args)).toEqual([{ p_uid: A, p_action: 'pvp_emote' }]);
    expect(callsTo('pvp_commit')).toEqual([]);
  });

  it('is HTTP 429 on the wire', async () => {
    script();
    fake.world.answers.pvp_rate = false;
    const res = await post(JSON.stringify(emote), 'action');
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ ok: false, error: 'slow' });
  });

  it('lets the emote through while there is budget', async () => {
    script();
    fake.world.answers.pvp_rate = true;
    expect((await pvp.handleAction(A, emote)).ok).toBe(true);
    expect(callsTo('pvp_commit')).toHaveLength(1);
  });

  it('does not charge a retry of an emote that is already on the match', async () => {
    script({ applied: true });
    fake.world.answers.pvp_rate = false;
    expect((await pvp.handleAction(A, emote)).ok).toBe(true);
    expect(callsTo('pvp_rate')).toEqual([]);
    expect(callsTo('pvp_commit')).toEqual([]);
  });

  it('does not charge any other move to it', async () => {
    script();
    fake.world.answers.pvp_rate = false;
    const mulligan = { ...emote, intent: { type: 'mulligan', toss: [] } };
    expect((await pvp.handleAction(A, mulligan)).ok).toBe(true);
    expect(callsTo('pvp_rate')).toEqual([]);
  });

  it('gives no free emote when the database cannot count', async () => {
    script();
    fake.world.answers.pvp_rate = failure('canceling statement due to statement timeout', '57014');
    expect(await pvp.handleAction(A, emote)).toEqual({ ok: false, error: 'server', message: SERVER_LINE });
    expect(callsTo('pvp_commit')).toEqual([]);
  });
});

describe('the clock\'s sweep', () => {
  let NOW;
  beforeEach(() => { NOW = Date.now(); });
  // The clock ran out a second ago, with both players seen just now.
  const due = (id, over = {}) => loaded({ id, deadline: new Date(NOW - 1000).toISOString(), ...over }, NOW);
  const script = ({ ids, matches, orphans = 0 }) => {
    fake.world.answers.pvp_close_orphans = orphans;
    fake.world.answers.pvp_claim_pairs = [];
    fake.world.answers.pvp_due = ids;
    fake.world.answers.pvp_load = ({ p_match }) => {
      const match = matches[p_match];
      if (typeof match === 'function') return match();
      return match;
    };
    fake.world.answers.pvp_commit = { ok: true, settled: null };
  };

  it('closes the matches with a seat missing first, and says how many', async () => {
    script({ ids: [], matches: {}, orphans: 3 });
    const swept = await pvp.handleTimeout(NOW);
    expect(swept).toMatchObject({ ok: true, due: 0, orphans: 3 });
    const order = fake.world.calls.map((call) => call.name);
    expect(order.indexOf('pvp_close_orphans')).toBe(0);
    expect(order.indexOf('pvp_due')).toBeGreaterThan(0);
  });

  it.each([
    ['PostgREST has no such function', failure('Could not find the function public.pvp_close_orphans', 'PGRST202', 404)],
    ['PostgREST has no such relation', failure('Could not find the table', 'PGRST205', 404)],
    ['Postgres has no such function', failure('function public.pvp_close_orphans() does not exist', '42883', 404)],
    ['the gateway answers 404 with no code', failure('Not Found', '', 404)],
  ])('keeps the clock running, and quiet, where %s', async (_name, missing) => {
    script({ ids: [], matches: {} });
    fake.world.answers.pvp_close_orphans = missing;
    const swept = await pvp.handleTimeout(NOW);
    expect(swept).toMatchObject({ ok: true, orphans: 0 });
    expect(callsTo('pvp_due')).toHaveLength(1);
    expect(fake.world.reported).toEqual([]);
  });

  it('keeps the clock running, and reports, when the sweep fails any other way', async () => {
    script({ ids: [], matches: {} });
    fake.world.answers.pvp_close_orphans = failure('canceling statement due to statement timeout', '57014', 500);
    const swept = await pvp.handleTimeout(NOW);
    expect(swept).toMatchObject({ ok: true, orphans: 0 });
    expect(callsTo('pvp_due')).toHaveLength(1);
    expect(fake.world.reported).toEqual([
      { message: 'canceling statement due to statement timeout', fn: 'pvp-rpc:pvp_close_orphans' },
    ]);
  });

  it.each([
    ['whose load throws', () => { throw new Error('connection reset'); }],
    ['with a state the engine cannot read', () => due('bad', { state: { phase: 'main', turn: 'a', turnNumber: 3, version: 2 } })],
  ])('goes on to the matches behind one %s', async (_name, bad) => {
    script({ ids: ['bad', 'good'], matches: { bad, good: due('good') } });
    const swept = await pvp.handleTimeout(NOW);
    expect(swept).toMatchObject({ ok: true, due: 2, finished: 1, errors: 1 });
    expect(fake.world.reported.map((entry) => entry.fn)).toEqual(['pvp-timeout']);
    const ended = callsTo('pvp_commit').map((call) => call.args.p_body);
    expect(ended).toHaveLength(1);
    expect(ended[0].match_id).toBe('good');
    expect(ended[0].intent).toEqual({ type: 'timeout' });
  });

  it('does not spend a live turn when the due list is ahead of this clock', async () => {
    const live = loaded({ deadline: new Date(NOW + 30_000).toISOString() }, NOW);
    script({ ids: [MATCH], matches: { [MATCH]: live } });
    fake.world.answers.pvp_presence = { ok: true, extended: false };
    const swept = await pvp.handleTimeout(NOW);
    expect(swept).toMatchObject({ ok: true, due: 1, finished: 0, errors: 0 });
    expect(callsTo('pvp_commit').map((call) => call.args.p_body.intent)).toEqual([]);
    expect(callsTo('pvp_commit').some((call) => call.args.p_body.intent?.type === 'end')).toBe(false);
  });

  it('ends a match whose second seat has gone without throwing', async () => {
    const one = due('one');
    one.players = [one.players[1]];
    script({ ids: ['one'], matches: { one } });
    const swept = await pvp.handleTimeout(NOW);
    expect(swept).toMatchObject({ ok: true, due: 1, finished: 1, errors: 0 });
    const [commit] = callsTo('pvp_commit');
    expect(commit.args.p_body.views.map((row) => row.user_id)).toEqual([B]);
    expect(fake.world.reported).toEqual([]);
  });
});

describe('giving a stool up', () => {
  it('lets a closing page leave a waiting stool only', async () => {
    fake.world.answers.pvp_leave_queue = { ok: true };
    expect(await pvp.handleQueue(A, { op: 'leave' })).toEqual({ ok: true });
    expect(callsTo('pvp_leave_queue')).toHaveLength(1);
    expect(callsTo('pvp_give_up_stool')).toEqual([]);
  });

  it('stands up from a claimed stool when the player asked to cancel', async () => {
    fake.world.answers.pvp_give_up_stool = { ok: true, status: 'left' };
    expect(await pvp.handleQueue(A, { op: 'leave', giveUp: true })).toEqual({ ok: true, status: 'left' });
    expect(callsTo('pvp_give_up_stool')).toEqual([{ name: 'pvp_give_up_stool', args: { p_uid: A } }]);
    fake.world.calls = [];
    fake.world.answers.pvp_give_up_stool = { ok: true, status: 'left' };
    expect(await pvp.handleQueue(A, { op: 'leave', giveUp: true, enqueuedAt: '2027-01-01T00:00:00Z' })).toEqual({ ok: true, status: 'left' });
    expect(callsTo('pvp_give_up_stool')[0].args).toEqual({ p_uid: A, p_since: '2027-01-01T00:00:00Z' });
    expect(callsTo('pvp_leave_queue')).toEqual([]);
  });

  it('shows the match when the cancel arrived after it opened', async () => {
    fake.world.answers.pvp_give_up_stool = { ok: true, status: 'active', match_id: MATCH };
    fake.world.answers.pvp_load = () => loaded();
    const answer = await pvp.handleQueue(A, { op: 'leave', giveUp: true });
    expect(answer.ok).toBe(true);
    expect(answer.view?.matchId).toBe(MATCH);
  });

  it('falls back to the older leave where the new function is not migrated in yet', async () => {
    fake.world.answers.pvp_give_up_stool = failure('Could not find the function public.pvp_give_up_stool', 'PGRST202', 404);
    fake.world.answers.pvp_leave_queue = { ok: true };
    expect(await pvp.handleQueue(A, { op: 'leave', giveUp: true })).toEqual({ ok: true });
    expect(callsTo('pvp_leave_queue')).toHaveLength(1);
  });
});

describe('looking an invite up', () => {
  it('says whose table it is and on what rule, and not what the host is playing', async () => {
    fake.world.answers.pvp_rate = true;
    fake.world.answers.pvp_invite_get = {
      ok: true, code: 'abc123', host_id: B, deck: DECK, rating: 1234, name: 'Bravo', kind: 'gang', rules: { id: 'rough', hp: 20 }, gang_id: MATCH,
    };
    expect(await pvp.handleInvite(A, { op: 'preview', code: 'abc123' })).toEqual({
      ok: true, code: 'abc123', name: 'Bravo', kind: 'gang', rules: { id: 'rough' },
    });
    expect(callsTo('pvp_rate').map((call) => call.args)).toEqual([{ p_uid: A, p_action: 'pvp_invite_read' }]);
  });

  it('answers a code nobody left, and a database that did not answer, as before', async () => {
    fake.world.answers.pvp_rate = true;
    fake.world.answers.pvp_invite_get = { ok: false, error: 'missing' };
    expect(await pvp.handleInvite(A, { op: 'preview', code: 'abc123' })).toEqual({ ok: false, error: 'missing' });
    fake.world.answers.pvp_invite_get = failure('connection reset', '08006', 503);
    expect(await pvp.handleInvite(A, { op: 'preview', code: 'abc123' })).toMatchObject({ ok: false, error: 'server' });
  });

  it('does not look a code up once the minute is full', async () => {
    fake.world.answers.pvp_rate = false;
    fake.world.answers.pvp_invite_get = { ok: true, code: 'abc123', name: 'Bravo' };
    expect(await pvp.handleInvite(A, { op: 'preview', code: 'abc123' })).toEqual({ ok: false, error: 'slow' });
    expect(callsTo('pvp_invite_get')).toEqual([]);
  });
});

describe('accepting an invite', () => {
  const invite = {
    ok: true, code: 'abc123', host_id: B, deck: DECK, rating: 1000, name: 'Bravo', kind: 'friend', rules: null, gang_id: null,
  };
  const accept = { op: 'accept', code: 'abc123', deck: DECK, name: 'Alpha' };
  const script = (opened) => {
    fake.world.answers.pvp_rate = true;
    fake.world.answers.pvp_invite_get = invite;
    fake.world.answers.pvp_open_direct = opened;
    fake.world.answers.pvp_invite_fill = { ok: true };
    fake.world.answers.pvp_load = () => loaded();
  };

  it('refuses a host deck that is no longer legal, and opens nothing', async () => {
    script({ ok: true, match_id: MATCH, spent: true });
    fake.world.answers.pvp_invite_get = { ...invite, deck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 999] };
    const answer = await pvp.handleInvite(A, accept);
    expect(answer).toMatchObject({ ok: false, error: 'deck' });
    expect(answer.message).toMatch(/no longer legal/);
    expect(callsTo('pvp_open_direct')).toEqual([]);
  });

  it('seats the host first and names the invite, so the opening can spend it', async () => {
    script({ ok: true, match_id: MATCH, spent: true });
    expect((await pvp.handleInvite(A, accept)).ok).toBe(true);
    const [opening] = callsTo('pvp_open_direct');
    expect(opening.args.p_body.invite_code).toBe('abc123');
    expect(opening.args.p_body.players.map((row) => [row.user_id, row.seat])).toEqual([[B, 'a'], [A, 'b']]);
  });

  it('tells two players of the same name apart, on the seats and in the log', async () => {
    script({ ok: true, match_id: MATCH, spent: true });
    expect((await pvp.handleInvite(A, { ...accept, name: 'Bravo' })).ok).toBe(true);
    const body = callsTo('pvp_open_direct')[0].args.p_body;
    expect(body.players.map((row) => row.name)).toEqual(['Bravo', 'The Other Bravo']);
    expect([body.state.seats.a.name, body.state.seats.b.name]).toEqual(['Bravo', 'The Other Bravo']);
  });

  it('leaves the invite alone when the opening says it has spent it', async () => {
    script({ ok: true, match_id: MATCH, spent: true });
    expect((await pvp.handleInvite(A, accept)).ok).toBe(true);
    expect(callsTo('pvp_invite_fill')).toEqual([]);
    expect(fake.world.reported).toEqual([]);
  });

  it.each([
    ['taken', { ok: false, error: 'taken' }],
    ['busy', { ok: false, error: 'busy' }],
  ])('answers %s as it came, writing nothing more', async (_name, refused) => {
    script(refused);
    expect(await pvp.handleInvite(A, accept)).toEqual(refused);
    expect(callsTo('pvp_invite_fill')).toEqual([]);
    expect(callsTo('pvp_load')).toEqual([]);
  });

  it('fills the invite itself when the database does not say it has (it predates the opening that does)', async () => {
    script({ ok: true, match_id: MATCH });
    expect((await pvp.handleInvite(A, accept)).ok).toBe(true);
    const fills = callsTo('pvp_invite_fill');
    expect(fills).toHaveLength(1);
    expect(fills[0].args).toEqual({ p_code: 'abc123', p_match: callsTo('pvp_open_direct')[0].args.p_body.id });
    expect(fake.world.reported).toEqual([]);
  });

  it('reports a fill that lost, keeps no code in the report, and still shows the caller the match', async () => {
    script({ ok: true, match_id: MATCH });
    fake.world.answers.pvp_invite_fill = { ok: false, error: 'missing' };
    const answer = await pvp.handleInvite(A, accept);
    expect(answer.ok).toBe(true);
    expect(fake.world.reported).toHaveLength(1);
    expect(fake.world.reported[0].fn).toBe('pvp-invite-fill');
    expect(fake.world.reported[0].message).not.toMatch(/abc123/);
  });
});
