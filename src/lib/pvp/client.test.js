import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ session: null }));
const sockets = vi.hoisted(() => ({ made: [], last: null }));
vi.mock('@supabase/realtime-js', () => ({
  RealtimeClient: class {
    constructor() {
      this.handlers = [];
      sockets.made.push(this);
      sockets.last = this;
    }
    setAuth() { return Promise.resolve(); }
    disconnect() { this.closed = true; }
    channel() {
      const channel = {
        on: (_event, _filter, handler) => {
          this.handlers.push(handler);
          return channel;
        },
        subscribe: (cb) => {
          this.status = cb;
          cb('SUBSCRIBED');
          return channel;
        },
      };
      return channel;
    }
  },
}));
vi.mock('../../utils/supabaseClient.js', () => ({
  supabaseUrl: 'https://bar.test',
  supabaseAnonKey: 'anon-key',
  supabase: {
    auth: {
      getSession: () => auth.session(),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  },
}));

import { GIVE_UP_MS, leaveOnTheWayOut, pvpPost, watchViews } from './client.js';

const signedIn = async () => ({ data: { session: { access_token: 'token-1' } } });
const json = (status, body) => new Response(JSON.stringify(body), { status });

let sent;
let answer;
beforeEach(() => {
  auth.session = signedIn;
  sent = [];
  sockets.made = [];
  sockets.last = null;
  answer = async () => json(200, { ok: true });
  vi.stubGlobal('fetch', vi.fn((url, init) => {
    sent.push({ url, ...init, body: JSON.parse(init.body) });
    return answer(url, init);
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what the bar answered', () => {
  // The platform in front of the functions answers for itself when one is not
  // there to: no `ok`, and words meant for whoever runs it. They were printed
  // under "Take a stool".
  it.each([
    [401, { code: 401, message: 'Invalid JWT' }, 'auth'],
    [403, { code: 'FORBIDDEN', message: 'Forbidden' }, 'auth'],
    [404, { code: 'NOT_FOUND', message: 'Requested function was not found' }, 'server'],
    [503, { code: 'BOOT_ERROR', message: 'Function failed to start (please check logs)' }, 'server'],
    [546, { code: 'WORKER_LIMIT', message: 'Function failed due to not having enough compute resources (please check logs)' }, 'server'],
  ])('keeps the platform\'s own %i to itself', async (status, body, error) => {
    answer = async () => json(status, body);
    expect(await pvpPost('pvp-queue', { op: 'join' })).toEqual({ ok: false, error });
  });

  it('keeps a page of HTML and a body that is no object to itself', async () => {
    answer = async () => new Response('<h1>502 Bad Gateway</h1>', { status: 502 });
    expect(await pvpPost('pvp-queue', { op: 'status' })).toEqual({ ok: false, error: 'server' });
    answer = async () => json(200, [1]);
    expect(await pvpPost('pvp-queue', { op: 'status' })).toEqual({ ok: false, error: 'server' });
  });

  it('hands on what the function said, refusals and their words included', async () => {
    const refused = { ok: false, error: 'deck', message: 'That deck has a card you do not own.' };
    answer = async () => json(400, refused);
    expect(await pvpPost('pvp-queue', { op: 'join' })).toEqual(refused);
  });
});

describe('a request that gets no answer', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it('is given up after ten seconds, and dropped', async () => {
    expect(GIVE_UP_MS).toBe(10_000);
    answer = () => new Promise(() => {});
    let result;
    pvpPost('pvp-action', { op: 'sync' }).then((value) => { result = value; });
    await vi.advanceTimersByTimeAsync(9_900);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(result).toEqual({ ok: false, error: 'unreachable' });
    expect(sent[0].signal.aborted).toBe(true);
  });

  it('counts the wait for the session too, and sends nothing once it has given up', async () => {
    let restore;
    auth.session = () => new Promise((resolve) => { restore = resolve; });
    let result;
    pvpPost('pvp-queue', { op: 'join' }).then((value) => { result = value; });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(result).toEqual({ ok: false, error: 'unreachable' });
    // The player has been told nothing went, so nothing may.
    restore(await signedIn());
    await vi.advanceTimersByTimeAsync(10);
    expect(sent).toHaveLength(0);
  });

  it('answers when the session cannot be read or the line is down', async () => {
    auth.session = async () => { throw new Error('lock timeout'); };
    expect(await pvpPost('pvp-queue', { op: 'status' })).toEqual({ ok: false, error: 'unreachable' });
    auth.session = signedIn;
    answer = async () => { throw new TypeError('Failed to fetch'); };
    expect(await pvpPost('pvp-queue', { op: 'status' })).toEqual({ ok: false, error: 'unreachable' });
  });

  // An hour-old session is renewed as it is read, and with the line down
  // supabase-js hands back none, with the reason beside it.
  it('does not call a player signed out whose session could not be renewed', async () => {
    const error = Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError' });
    auth.session = async () => ({ data: { session: null }, error });
    expect(await pvpPost('pvp-queue', { op: 'status' })).toEqual({ ok: false, error: 'unreachable' });
    auth.session = async () => ({ data: { session: null }, error: null });
    expect(await pvpPost('pvp-queue', { op: 'status' })).toEqual({ ok: false, error: 'auth' });
  });

  it('leaves no clock running behind an answer that came', async () => {
    await pvpPost('pvp-queue', { op: 'status' });
    expect(vi.getTimerCount()).toBe(0);
    expect(sent[0].signal.aborted).toBe(false);
  });
});

describe('the leave a closing page sends', () => {
  it('goes at once, outlives the page, and carries the token of the last request', async () => {
    await pvpPost('pvp-queue', { op: 'join' });
    // No session read: a page that is going has no time to wait for one.
    auth.session = () => { throw new Error('asked for the session'); };
    leaveOnTheWayOut();
    expect(sent.at(-1)).toMatchObject({
      url: 'https://bar.test/functions/v1/pvp-queue', keepalive: true, body: { op: 'leave' },
    });
    expect(sent.at(-1).headers.authorization).toBe('Bearer token-1');
  });

  it('is nobody\'s business when it fails', async () => {
    await pvpPost('pvp-queue', { op: 'join' });
    answer = async () => { throw new TypeError('Failed to fetch'); };
    expect(() => leaveOnTheWayOut()).not.toThrow();
    vi.stubGlobal('fetch', () => { throw new TypeError('keepalive'); });
    expect(() => leaveOnTheWayOut()).not.toThrow();
  });

  it('is not sent for somebody who has signed out', async () => {
    await pvpPost('pvp-queue', { op: 'join' });
    auth.session = async () => ({ data: { session: null } });
    expect(await pvpPost('pvp-queue', { op: 'status' })).toEqual({ ok: false, error: 'auth' });
    const before = sent.length;
    leaveOnTheWayOut();
    expect(sent).toHaveLength(before);
  });
});

describe('the live socket', () => {
  it('comes back after the channel drops, and tells the poll meanwhile', async () => {
    vi.useFakeTimers();
    const live = [];
    const stop = watchViews('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', () => {}, (up) => live.push(up));
    await vi.advanceTimersByTimeAsync(0);
    expect(live).toEqual([true]);
    sockets.last.status('CHANNEL_ERROR');
    expect(live).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets.made.length).toBeGreaterThan(1);
    expect(live.at(-1)).toBe(true);
    stop();
    vi.useRealTimers();
  });
});
