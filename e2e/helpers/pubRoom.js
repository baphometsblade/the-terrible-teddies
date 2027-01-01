// The bar a Pub Brawl spec talks to: the pvp edge functions' answers, made in
// this process by the real engine. CI has no local Supabase; the functions'
// own tests cover admission, and this drives the screens two players touch.
import { expect, REF, SLOW, stubSupabase } from './session.js';
import { DOOR_KEY, doorRecord } from '../../src/lib/door.js';
import { CONSENT_KEY, consentRecord } from '../../src/lib/consent.js';
import { createMatch, matchRules, projectFor, stateHash } from '../../src/lib/combat/engine.js';
import { acceptAction, freshMatch } from '../../src/lib/pvp/authority.js';
import { cardsFor } from '../../src/lib/pvp/decks.js';

export const A = '11111111-1111-4111-8111-111111111111';
export const B = '22222222-2222-4222-8222-222222222222';
export const MATCH = '33333333-3333-4333-8333-333333333333';
export const HOUSE_DECK = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
/** An invite code in the shape the server mints. */
export const CODE = '0a1b2c3d4e';

function tokenFor(id) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return [
    b64({ alg: 'HS256', typ: 'JWT' }),
    b64({ sub: id, role: 'authenticated', exp: 4102444800 }),
    'sig',
  ].join('.');
}

function sessionFor(id, email) {
  return {
    access_token: tokenFor(id),
    token_type: 'bearer',
    expires_in: 3600 * 24 * 365,
    expires_at: 4102444800,
    refresh_token: 'fake-refresh',
    user: {
      id, aud: 'authenticated', role: 'authenticated', email,
      email_confirmed_at: '2026-01-01T00:00:00Z',
      app_metadata: { provider: 'email' }, user_metadata: {},
      created_at: '2026-01-01T00:00:00Z',
    },
  };
}

/**
 * @param {number} turnMs how long a turn is given
 * @param {number} seed what the decks are shuffled by
 * @param {boolean} moves whether the bears have moves of their own, as every
 *   match has that the server deals now
 */
export function room({ turnMs = 60_000, seed = 9, moves: ownMoves = false } = {}) {
  const queue = [];
  const invites = new Map();
  let match = null;
  const views = {};
  const clocks = { turnMs, mulliganMs: 60_000 };
  const publish = () => {
    const { state, deadline } = match.live;
    for (const { id, seat } of match.players) {
      const foe = match.players.find((p) => p.seat !== seat);
      views[id] = {
        ...projectFor(state, seat),
        matchId: match.id,
        kind: match.kind,
        night: null,
        deadline: new Date(deadline).toISOString(),
        servedAt: Date.now(),
        selfAway: false,
        opponentAway: !!match.away?.[foe.id],
        yourRating: 1000,
        opponentRating: 1040,
        yourDelta: state.phase === 'over' ? (state.winner === seat ? 12 : -12) : null,
      };
    }
  };
  const open = (a, b, kind = 'ladder') => {
    const setup = {
      seed, deckA: cardsFor(a.deck), deckB: cardsFor(b.deck), nameA: 'QA Bear', nameB: 'Rival Bear',
      rules: ownMoves ? matchRules(null) : { id: 'standard', hp: 0, energy: 0, damage: 0 }, first: 'a',
    };
    match = {
      id: MATCH,
      kind,
      players: [{ id: a.user, seat: 'a' }, { id: b.user, seat: 'b' }],
      live: freshMatch(createMatch(setup), Date.now(), clocks),
      setup,
      actions: [],
      away: {},
    };
    publish();
  };
  const seatOf = (user) => match.players.find((p) => p.id === user)?.seat;
  const act = (user, body) => {
    const seat = seatOf(user);
    const admitted = acceptAction(match.live, {
      id: body.actionId, seat, turn: body.turn, version: body.version, intent: body.intent,
    }, Date.now(), clocks);
    if (!admitted.ok) return admitted;
    match.live = admitted.match;
    if (!admitted.idempotent && !admitted.heartbeat) {
      match.actions.push({ seat, intent: body.intent, server: body.intent?.type === 'timeout' });
    }
    publish();
    return { ok: true, view: views[user], matchId: match.id, hash: stateHash(match.live.state) };
  };
  let moves = 0;
  return {
    /** Seat two players without either pressing anything. */
    open: (deckA = HOUSE_DECK, deckB = HOUSE_DECK) => open({ user: A, deck: deckA }, { user: B, deck: deckB }),
    /** One move for a player, as their own client would send it. */
    move(user, intent) {
      const { state } = match.live;
      moves += 1;
      return act(user, { actionId: `room-${moves}`, turn: state.turnNumber, version: state.version, intent });
    },
    view: (user) => views[user],
    snapshot: () => match,
    away(user, gone) {
      match.away[user] = gone;
      publish();
    },
    invites,
    /** Who is in the queue, by account. */
    queued: () => queue.map((row) => row.user),
    handle(user, name, body) {
      if (name === 'pvp-queue' && body.op === 'leave') {
        const at = queue.findIndex((row) => row.user === user);
        if (at >= 0) queue.splice(at, 1);
        return { ok: true };
      }
      if (name === 'pvp-queue' && body.op === 'join') {
        if (match?.live?.state?.phase === 'over') match = null;
        if (!queue.find((row) => row.user === user)) queue.push({ user, deck: body.deck });
        if (!match && queue.length >= 2) open(queue[0], queue[1]);
        if (match) return { ok: true, view: views[user], matchId: match.id };
        return { ok: true, status: 'waiting', offerGhost: false, rating: 1000, waiting: queue.length, enqueued_at: new Date().toISOString() };
      }
      if (name === 'pvp-queue') {
        if (match && match.live?.state?.phase !== 'over' && seatOf(user)) {
          return { ok: true, view: views[user], matchId: match.id, status: 'active' };
        }
        return { ok: true, status: queue.find((row) => row.user === user) ? 'waiting' : 'empty', offerGhost: false, waiting: queue.length };
      }
      if (name === 'pvp-invite') {
        if (body.op === 'create') {
          invites.set(CODE, { user, deck: body.deck, kind: body.kind, rule: body.rule });
          return { ok: true, code: CODE, kind: body.kind };
        }
        const invite = invites.get(body.code);
        if (!invite) return { ok: false, error: 'missing' };
        if (body.op === 'preview') {
          return { ok: true, code: CODE, name: 'QA Bear', kind: invite.kind, rules: { id: invite.rule } };
        }
        if (invite.user === user) return { ok: false, error: 'self' };
        invites.delete(body.code);
        open(invite, { user, deck: body.deck }, invite.kind);
        return { ok: true, view: views[user], matchId: match.id };
      }
      if (!match) return { ok: false, error: 'missing' };
      if (body.op === 'sync') return { ok: true, view: views[user], matchId: match.id };
      return act(user, body);
    },
  };
}

/** A new browser context past the door and the cookie question. */
export async function regular(browser, options = {}) {
  const context = await browser.newContext(options);
  await context.addInitScript(([door, doorValue, consent, consentValue]) => {
    localStorage.setItem(door, doorValue);
    localStorage.setItem(consent, consentValue);
  }, [DOOR_KEY, doorRecord('pass', 0), CONSENT_KEY, consentRecord('granted', 0)]);
  return context;
}

/**
 * Sign a page in as one of the two and take it to the menu, with every pvp call
 * answered by `bar`. `refuse(name, body)` may answer first, or return null.
 */
export async function bootPub(page, id, bar, { save = {}, refuse = null, social = null, path = '/' } = {}) {
  await stubSupabase(page);
  await page.route('**/functions/v1/pvp-*', async (route) => {
    const name = route.request().url().split('/functions/v1/')[1].split('?')[0];
    const body = route.request().postDataJSON() || {};
    const first = refuse ? await refuse(name, body, route) : null;
    if (first === 'handled') return;
    await route.fulfill({ json: first || bar.handle(id, name, body) });
  });
  if (social) await page.route('**/rest/v1/rpc/my_social', (route) => route.fulfill({ json: social }));
  await page.addInitScript(([key, session, state]) => {
    localStorage.setItem(key, JSON.stringify(session));
    if (!localStorage.getItem('terrible-teddies-storage')) {
      localStorage.setItem('terrible-teddies-storage', JSON.stringify({ state, version: 3 }));
    }
  }, [`sb-${REF}-auth-token`, sessionFor(id, `${id.slice(0, 8)}@example.com`), {
    tutorialCompleted: true, lastLoginDate: new Date().toDateString(), playerName: 'QA Bear', ...save,
  }]);
  await page.goto(path);
  // An invite's link opens the pub itself. Anything else lands on the menu.
  if (path.includes('pub=')) await expect(page.locator('[data-screen="pub"]')).toBeAttached(SLOW);
  else await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
}

export async function enterPub(page) {
  await page.getByRole('button', { name: 'Pub Brawl' }).click();
  // Attached, not visible: over a match the screen's own box is empty, and the
  // table is laid over the window.
  await expect(page.locator('[data-screen="pub"]')).toBeAttached(SLOW);
}
