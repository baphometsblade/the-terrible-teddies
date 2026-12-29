import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The pub on its real client, with only the network in the test's hands:
// PubBrawl.test.jsx answers for pvpPost, and what goes wrong here goes wrong
// under it.
const net = vi.hoisted(() => ({ sent: [], answer: null, session: null }));
vi.mock('@/lib/seasons', async (importOriginal) => ({
  ...(await importOriginal()),
  isCardAvailable: () => true,
  refreshPackSeasons: () => Promise.resolve(),
}));
vi.mock('@/utils/supabaseClient', () => ({
  supabaseUrl: 'https://bar.test',
  supabaseAnonKey: 'anon-key',
  supabase: {
    auth: {
      getSession: () => net.session(),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  },
}));
// A socket that never comes up, so the poll is all there is.
vi.mock('@supabase/realtime-js', () => ({
  RealtimeClient: class {
    async setAuth() {}
    channel() { return { on: () => ({ subscribe() {} }) }; }
    disconnect() {}
  },
}));
vi.mock('@/stores/gameStore', async (importOriginal) => ({
  ALL_CARDS: (await importOriginal()).ALL_CARDS,
  useGameStore: (sel) => sel({
    playerName: 'Fresh Meat',
    ownedCards: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    currentDeck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    savedDecks: [],
    recordLiveBrawl: () => null,
  }),
}));
vi.mock('@/lib/social/client', async (importOriginal) => ({
  ...(await importOriginal()),
  loadSocial: async () => ({ ok: false, reason: 'auth' }),
  drawGhost: async () => ({ ok: false, reason: 'empty' }),
}));
vi.mock('./pub/pubBook', () => ({ takeMatch: () => true }));

import { cardsFor } from '@/lib/pvp/decks';
import { SERVER_LINE } from '@/lib/pvp/lines';
import { applyIntent, createMatch, projectFor } from '@/lib/combat/engine';
import PubBrawl from './PubBrawl';
import { PUB_SEAT_KEY } from '@/lib/pubSeat';
import { GHOST_NONE, QUEUE_STUCK, SEAT_ASKING, TABLE } from './pub/pubLines';

const DECK = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const CODE = '0a1b2c3d4e';
const table = (more) => {
  let state = createMatch({
    seed: 9, deckA: cardsFor(DECK), deckB: cardsFor(DECK), nameA: 'Fresh Meat', nameB: 'DreadBear',
    rules: { id: 'standard', hp: 0, energy: 0, damage: 0 }, first: 'a',
  });
  for (const seat of ['a', 'b']) ({ state } = applyIntent(state, { seat, intent: { type: 'mulligan', toss: [] } }));
  return {
    ...projectFor(state, 'a'), matchId: 'm-1', kind: 'ladder', night: null, servedAt: Date.now(),
    deadline: new Date(Date.now() + 90_000).toISOString(), opponentAway: false,
    yourRating: 1000, opponentRating: 1040, yourDelta: null, ...more,
  };
};
const json = (status, body) => new Response(JSON.stringify(body), { status });
const signedIn = async () => ({ data: { session: { access_token: 'token-1', user: { id: 'me' } } } });

describe('PubBrawl on a bad line', () => {
  let host;
  let root;
  let unhandled;
  const heard = (error) => unhandled.push(String(error?.message || error));

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    Object.assign(net, { sent: [], answer: null, session: signedIn, down: false });
    unhandled = [];
    process.on('unhandledRejection', heard);
    vi.stubGlobal('fetch', (url, init) => {
      const call = { fn: url.split('/').pop(), keepalive: init.keepalive, ...JSON.parse(init.body) };
      net.sent.push(call);
      return Promise.resolve(net.answer(call));
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    process.off('unhandledRejection', heard);
    vi.unstubAllGlobals();
    vi.useRealTimers();
    show('visible');
  });

  const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const show = (state) => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const press = async (name) => {
    const button = [...host.querySelectorAll('button')].find((node) => node.textContent.trim() === name);
    await act(async () => { button.click(); });
    await wait(10);
  };
  const count = (op) => net.sent.filter((call) => call.op === op).length;
  const stage = () => host.querySelector('[data-pub-stage]').dataset.pubStage;
  const open = async (answer, props) => {
    net.answer = answer;
    await act(async () => { root.render(<PubBrawl onLeave={() => {}} onGhost={() => {}} {...props} />); });
    await wait(50);
  };
  const seatedAt = (view, more) => async (call) => (
    more?.(call) || json(200, call.op === 'status' ? { ok: true, status: 'active', view } : { ok: true, view })
  );
  const queuedUp = async (props) => {
    await open(async ({ op }) => json(200, { ok: true, status: op === 'status' ? net.at || 'empty' : 'waiting', rating: 1000 }), props);
    net.at = 'waiting';
    await press('Take a stool');
    expect(stage()).toBe('queue');
  };
  beforeEach(() => { net.at = ''; });

  it('goes on asking after a look at the match that never came back', async () => {
    const view = table();
    let hang = false;
    await open(seatedAt(view, ({ op, intent }) => (
      hang && (op === 'sync' || intent) ? new Promise(() => {}) : null
    )));
    expect(stage()).toBe('table');
    hang = true;
    await wait(1_000);
    const asked = count('sync');
    await wait(15_000);
    expect(count('sync')).toBeGreaterThan(asked);
    expect(host.textContent).toContain(TABLE.offline);
    hang = false;
    await wait(11_000);
    expect(host.textContent).not.toContain(TABLE.offline);
  });

  it('says so when the bar keeps failing, not for one stumble, and stops when it is well', async () => {
    const view = table();
    let failures = 0;
    await open(seatedAt(view, ({ op }) => {
      if (op !== 'sync' || !failures) return null;
      failures -= 1;
      return json(500, { ok: false, error: 'server' });
    }));
    failures = 1;
    await wait(800);
    expect(failures).toBe(0);
    expect(host.textContent).not.toContain(TABLE.offline);
    await wait(800);
    failures = 3;
    await wait(2_300);
    expect(failures).toBe(0);
    expect(host.textContent).toContain(TABLE.offline);
    await wait(1_000);
    expect(host.textContent).not.toContain(TABLE.offline);
  });

  it('says so in the queue as well, and stays in it', async () => {
    await queuedUp();
    const well = net.answer;
    net.answer = async () => json(503, { code: 'BOOT_ERROR', message: 'Function failed to start (please check logs)' });
    await wait(7_000);
    expect(stage()).toBe('queue');
    expect(host.textContent).toContain(TABLE.offline);
    net.answer = well;
    await wait(4_000);
    expect(host.textContent).not.toContain(TABLE.offline);
  });

  it('survives a session that cannot be read', async () => {
    const view = table();
    await open(seatedAt(view));
    expect(stage()).toBe('table');
    net.session = () => Promise.reject(new Error('lock timeout'));
    await wait(12_000);
    expect(host.textContent).toContain(TABLE.offline);
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await open(seatedAt(view));
    vi.useRealTimers();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(unhandled).toEqual([]);
  });

  it.each([
    [401, { code: 401, message: 'Invalid JWT' }, TABLE.signedOut],
    [404, { code: 'NOT_FOUND', message: 'Requested function was not found' }, SERVER_LINE],
  ])('says in its own words what the platform\'s %i means', async (status, body, line) => {
    await open(async ({ op }) => (op === 'join' ? json(status, body) : json(200, { ok: true, status: 'empty' })));
    await press('Take a stool');
    expect(host.textContent).toContain(line);
    expect(host.textContent).not.toContain(body.message);
  });

  // A reload in the middle of a match comes straight back to the pub, and the
  // match's clock runs whether or not this one look was answered.
  describe('when the look on opening is lost', () => {
    const line = (then) => async ({ op }) => {
      if (op === 'status' && net.down) return json(502, '<html>');
      return then({ op });
    };
    beforeEach(() => {
      net.down = true;
      sessionStorage.setItem(PUB_SEAT_KEY, JSON.stringify({ uid: 'me', at: Date.now() }));
    });
    afterEach(() => sessionStorage.clear());

    it('goes on asking until it has the table', async () => {
      await open(line(seatedAt(table())));
      expect(stage()).toBe('lobby');
      expect(host.textContent).toContain(SEAT_ASKING);
      await wait(7_000);
      expect(stage()).toBe('lobby');
      net.down = false;
      await wait(4_000);
      expect(stage()).toBe('table');
    });

    it('stops when there is no seat, and does not show a match that is over', async () => {
      await open(line(async () => json(200, { ok: true, status: 'empty', view: table({ phase: 'over', youWon: true }) })));
      net.down = false;
      await wait(4_000);
      expect(stage()).toBe('lobby');
      expect(host.textContent).not.toContain(SEAT_ASKING);
      const asked = count('status');
      await wait(10_000);
      expect(count('status')).toBe(asked);
    });

    it('says nothing about a table to a player who had none', async () => {
      sessionStorage.clear();
      await open(line(async () => json(200, { ok: true, status: 'empty' })));
      expect(host.textContent).not.toContain(SEAT_ASKING);
      net.down = false;
      await wait(4_000);
      expect(stage()).toBe('lobby');
    });

    it('asks again who is signed in while a token cannot be renewed', async () => {
      net.down = false;
      net.session = async () => ({ data: { session: null } });
      await open(seatedAt(table()));
      expect(stage()).toBe('lobby');
      net.session = signedIn;
      await wait(4_000);
      expect(stage()).toBe('table');
    });
  });

  // A function that failed may have done what it was asked first: the stool is
  // written before the answer is put together, and the match before its view.
  describe('when the bar fails half way', () => {
    const fails = () => json(500, { ok: false, error: 'server', message: SERVER_LINE });

    it('looks for a stool that was given before it did', async () => {
      await open(async ({ op }) => (op === 'join' ? fails() : json(200, { ok: true, status: net.at || 'empty', rating: 1000 })));
      net.at = 'waiting';
      await press('Take a stool');
      expect(stage()).toBe('lobby');
      expect(host.textContent).toContain(SERVER_LINE);
      await wait(4_000);
      expect(stage()).toBe('queue');
    });

    it('looks for a match that was opened on an invite before it did', async () => {
      const seat = table({ kind: 'friend' });
      await open(async ({ op }) => {
        if (op === 'accept') return fails();
        if (op === 'preview') return json(200, { ok: true, name: 'DreadBear', rules: { id: 'standard' } });
        return json(200, net.at ? { ok: true, status: 'active', view: seat } : { ok: true, status: 'empty' });
      }, { initialCode: CODE });
      await wait(400);
      net.at = 'active';
      await press('Sit at their table');
      expect(host.textContent).toContain(SERVER_LINE);
      await wait(4_000);
      expect(stage()).toBe('table');
    });

    it('says a stool may still be held, and gives it up with the page', async () => {
      await queuedUp();
      net.answer = async ({ op }) => (op === 'leave' ? fails() : new Promise(() => {}));
      await press('Leave the queue');
      expect(stage()).toBe('lobby');
      expect(host.textContent).toContain(QUEUE_STUCK);
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
      expect(count('leave')).toBe(2);
    });
  });

  it('opens no table and no queue on a line that has since come back', async () => {
    let bar = 'waiting';
    await open(async ({ op }) => {
      if (bar === 'down') return json(503, {});
      if (op === 'leave') bar = 'left';
      if (op === 'join') bar = 'waiting';
      return json(200, { ok: true, status: op === 'status' && !count('join') ? 'empty' : bar, rating: 1000, offerGhost: true });
    });
    await press('Take a stool');
    bar = 'down';
    await wait(7_000);
    expect(host.textContent).toContain(TABLE.offline);
    bar = 'waiting';
    await press('Nobody human. Fight a ghost.');
    expect(host.textContent).toContain(GHOST_NONE);
    await press('Take a stool');
    expect(stage()).toBe('queue');
    expect(host.textContent).not.toContain(TABLE.offline);
  });

  // A stool left by a closed tab was dealt a rated match hours later.
  describe('closing the page', () => {
    const leaves = () => net.sent.filter((call) => call.op === 'leave');
    const goes = () => act(async () => { window.dispatchEvent(new Event('pagehide')); });

    it('gives the stool up on the way out', async () => {
      await queuedUp();
      await goes();
      expect(leaves()).toEqual([{ fn: 'pvp-queue', op: 'leave', keepalive: true }]);
    });

    it('gives up one still being asked for', async () => {
      await open(async ({ op }) => (op === 'join' ? new Promise(() => {}) : json(200, { ok: true, status: 'empty' })));
      await press('Take a stool');
      await goes();
      expect(leaves()).toHaveLength(1);
    });

    // A reload is a page going too, and the match is still there after it.
    it('says nothing about a match, or from the lobby', async () => {
      await open(async () => json(200, { ok: true, status: 'empty' }));
      await goes();
      net.answer = seatedAt(table());
      await press('Take a stool');
      expect(stage()).toBe('table');
      await goes();
      expect(leaves()).toHaveLength(0);
    });

    // Another tab signed somebody else in: App takes the pub away unasked.
    it('gives it up as well when the pub is taken away', async () => {
      await queuedUp();
      await act(async () => { root.render(<p>sign in</p>); });
      expect(leaves()).toEqual([{ fn: 'pvp-queue', op: 'leave', keepalive: true }]);
    });

    it('is told the place is gone when the page comes back', async () => {
      await queuedUp();
      await goes();
      net.at = 'left';
      await wait(4_000);
      expect(stage()).toBe('lobby');
    });
  });

  it('keeps the stool from a hidden tab, asking about once a minute, and hears of the match there', async () => {
    await queuedUp();
    await act(async () => { show('hidden'); });
    const before = count('status');
    await wait(5 * 60_000);
    expect(count('status') - before).toBeGreaterThanOrEqual(4);
    expect(count('status') - before).toBeLessThanOrEqual(6);
    expect(count('leave')).toBe(0);
    net.answer = seatedAt(table());
    await wait(60_000);
    expect(stage()).toBe('table');
    // Seated, a hidden tab leaves it to the heartbeat, as before.
    const synced = count('sync');
    await wait(60_000);
    expect(count('sync')).toBe(synced);
  });

  it('keeps a stool that was given while the tab was already hidden', async () => {
    let land;
    await open(async ({ op }) => (op === 'join' ? new Promise((resolve) => { land = resolve; }) : json(200, { ok: true, status: net.at || 'empty' })));
    await press('Take a stool');
    await act(async () => { show('hidden'); });
    net.at = 'waiting';
    await act(async () => { land(json(200, { ok: true, status: 'waiting', rating: 1000 })); });
    const before = count('status');
    await wait(2 * 60_000);
    expect(stage()).toBe('queue');
    expect(count('status')).toBeGreaterThan(before);
  });

  // An invite's match did not come from the queue, and a stool still held there
  // was dealt a stranger the moment it ended. The database stands both players
  // up itself once 20261228130100 is in; before it, this does.
  it('gives up its stool when a match comes from an invite, and not when it comes from the queue', async () => {
    await queuedUp({ initialCode: CODE });
    net.answer = seatedAt(table({ kind: 'friend' }));
    await wait(4_000);
    expect(stage()).toBe('table');
    expect(count('leave')).toBe(1);
    await wait(4_000);
    expect(count('leave')).toBe(1);
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    net.sent = [];
    net.at = '';
    await queuedUp();
    net.answer = seatedAt(table());
    await wait(4_000);
    expect(stage()).toBe('table');
    expect(count('leave')).toBe(0);
  });
});
