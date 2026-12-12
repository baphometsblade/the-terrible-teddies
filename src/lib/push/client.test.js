import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `auth.getSession` is what turning pings on reads to name the account in the
// marker it leaves for the re-arm.
vi.mock('../supabase.js', () => ({ supabase: { rpc: vi.fn(), auth: { getSession: vi.fn() } } }));

import { supabase } from '../supabase.js';
import { latestFunction } from '../migrationSql.js';
import {
  PUSH_MARKER_KEY, REARM_EVERY_MS, REARM_TIMEOUT_MS,
  disablePushSubscription, enablePushSubscription, letGoMark, rearmPushSubscription, releasePushForSignOut,
  saveNotificationPrefs,
} from './client.js';
import { PUSH_NOTES } from './copy.js';

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-one';
const ROW_GONE = { data: { ok: true }, error: null };
// What PostgREST answers for a function the database does not have yet: the
// page ships when the work is merged and the SQL when the owner applies it.
const NO_SUCH_FUNCTION = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
// What supabase-js answers when the request never got there, and for a server
// that failed or a session it refused: a call that did not work, as opposed to
// a database that has not got the function.
const FAILED_TO_FETCH = { data: null, error: { message: 'TypeError: Failed to fetch', code: '' }, status: 0 };
const SERVER_ERROR = { data: null, error: { message: 'upstream request timeout', code: '' }, status: 504 };
const REFUSED_SESSION = { data: null, error: { code: '42501', message: 'permission denied for function save_push_subscription' }, status: 403 };
const NEVER = () => new Promise(() => {});

// A subscription as the browser hands it over.
const subscriptionOf = (over = {}) => ({
  endpoint: ENDPOINT,
  unsubscribe: vi.fn(async () => true),
  toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: 'p256dh-key-0001', auth: 'auth-key-0001' } }),
  ...over,
});

const registrationOf = (getSubscription) => ({ pushManager: { getSubscription } });

// A browser that can push, less whatever `lacks` names. `workers` overrides
// what navigator.serviceWorker offers: by default a lookup that finds
// `registration`, and a `ready` that answers with it.
const pushingBrowser = (registration, workers = {}, lacks = []) => {
  if (!lacks.includes('Notification')) {
    vi.stubGlobal('Notification', Object.assign(function Notification() {}, {
      requestPermission: vi.fn(async () => 'granted'),
    }));
  }
  if (!lacks.includes('PushManager')) vi.stubGlobal('PushManager', function PushManager() {});
  if (lacks.includes('serviceWorker')) return null;
  const serviceWorker = {
    getRegistration: vi.fn(async () => registration),
    ready: Promise.resolve(registration),
    ...workers,
  };
  Object.defineProperty(navigator, 'serviceWorker', { value: serviceWorker, configurable: true });
  return serviceWorker;
};

beforeEach(() => {
  supabase.rpc.mockReset();
});

afterEach(() => {
  delete navigator.serviceWorker;
  // A test that pretended to be an iPhone puts the real agent back.
  delete navigator.userAgent;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('releasePushForSignOut', () => {
  it('deletes the account row by its endpoint, unsubscribes the browser, and says so', async () => {
    vi.useFakeTimers();
    const subscription = subscriptionOf();
    pushingBrowser(registrationOf(vi.fn(async () => subscription)));
    supabase.rpc.mockResolvedValue(ROW_GONE);

    const result = await releasePushForSignOut();

    // Exactly this: no timedOut key on a release that finished.
    expect(result).toEqual({ ok: true, released: true });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith('delete_push_subscription', { p_endpoint: ENDPOINT });
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
    // The timer that bounds it does not outlive it.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up at the deadline when the push service never answers an unsubscribe', async () => {
    vi.useFakeTimers();
    pushingBrowser(registrationOf(vi.fn(async () => subscriptionOf({ unsubscribe: NEVER }))));
    supabase.rpc.mockResolvedValue(ROW_GONE);

    let settled = false;
    const release = releasePushForSignOut({ timeoutMs: 3000 });
    release.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(2999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    // Exactly the shape the caller reads: nothing it could put back.
    await expect(release).resolves.toEqual({ ok: false, released: false, timedOut: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('has already deleted the row by the deadline, whatever the push service does', async () => {
    // The row is what keeps the account's pings coming, so a push service that
    // never answers must not be the reason it stays.
    vi.useFakeTimers();
    pushingBrowser(registrationOf(vi.fn(async () => subscriptionOf({ unsubscribe: NEVER }))));
    supabase.rpc.mockResolvedValue(ROW_GONE);

    const release = releasePushForSignOut({ timeoutMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);
    await release;

    expect(supabase.rpc).toHaveBeenCalledWith('delete_push_subscription', { p_endpoint: ENDPOINT });
  });

  it('says the subscription is gone when the unsubscribe went through and only the row call is slow', async () => {
    // A sign-out that then fails must be able to put the subscription back, and
    // it only does that on `released`. A row delete slower than the deadline is
    // the same bad network that fails the sign-out, so this is the case that
    // matters: the browser has already let go, and the answer must say so.
    vi.useFakeTimers();
    const subscription = subscriptionOf();
    pushingBrowser(registrationOf(vi.fn(async () => subscription)));
    supabase.rpc.mockImplementation(NEVER);

    const release = releasePushForSignOut({ timeoutMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);

    await expect(release).resolves.toEqual({ ok: false, released: true, timedOut: true });
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not say the subscription is gone when the browser said it was not unsubscribed', async () => {
    // `false` is a browser saying there was nothing to unsubscribe, which is
    // not proof of anything the player could be given back.
    vi.useFakeTimers();
    pushingBrowser(registrationOf(vi.fn(async () => subscriptionOf({ unsubscribe: vi.fn(async () => false) }))));
    supabase.rpc.mockImplementation(NEVER);

    const release = releasePushForSignOut({ timeoutMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);

    await expect(release).resolves.toEqual({ ok: false, released: false, timedOut: true });
  });

  it('does not say the subscription is gone when the unsubscribe throws and the row call is slow', async () => {
    vi.useFakeTimers();
    pushingBrowser(registrationOf(vi.fn(async () => subscriptionOf({
      unsubscribe: vi.fn(async () => { throw new Error('push service error'); }),
    }))));
    supabase.rpc.mockImplementation(NEVER);

    const release = releasePushForSignOut({ timeoutMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);

    await expect(release).resolves.toEqual({ ok: false, released: false, timedOut: true });
  });

  it('gives up at the deadline when `ready` is all the browser offers and it never settles', async () => {
    vi.useFakeTimers();
    pushingBrowser(undefined, { getRegistration: undefined, ready: NEVER() });

    const release = releasePushForSignOut({ timeoutMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);

    await expect(release).resolves.toEqual({ ok: false, released: false, timedOut: true });
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up at the deadline when the lookup of the registration never settles', async () => {
    vi.useFakeTimers();
    pushingBrowser(undefined, { getRegistration: NEVER });

    const release = releasePushForSignOut({ timeoutMs: 1500 });
    await vi.advanceTimersByTimeAsync(1500);

    await expect(release).resolves.toEqual({ ok: false, released: false, timedOut: true });
  });

  it('answers at once, waiting for nothing, when no worker is registered', async () => {
    // `ready` never settles with no worker. Under fake timers nothing advances
    // the clock, so a release that waited on it would never come back.
    vi.useFakeTimers();
    pushingBrowser(undefined, { ready: NEVER() });

    await expect(releasePushForSignOut()).resolves.toEqual({ ok: true, released: false });
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['anything at all (jsdom has no push)', null],
    ['Notification', ['Notification']],
    ['PushManager', ['PushManager']],
    ['a service worker', ['serviceWorker']],
  ])('answers at once when the browser lacks %s', async (_name, lacks) => {
    vi.useFakeTimers();
    if (lacks) pushingBrowser(registrationOf(vi.fn(async () => subscriptionOf())), {}, lacks);

    await expect(releasePushForSignOut()).resolves.toEqual({ ok: true, released: false });
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases nothing when the browser holds no subscription', async () => {
    pushingBrowser(registrationOf(vi.fn(async () => null)));

    await expect(releasePushForSignOut()).resolves.toEqual({ ok: true, released: false });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['getSubscription rejects', () => pushingBrowser(registrationOf(vi.fn(async () => { throw new Error('InvalidStateError'); })))],
    ['getSubscription throws at once', () => pushingBrowser(registrationOf(() => { throw new Error('sync'); }))],
    ['getRegistration rejects', () => pushingBrowser(undefined, { getRegistration: vi.fn(async () => { throw new Error('SecurityError'); }) })],
  ])('does not throw when the browser will not say what it holds (%s)', async (_name, install) => {
    install();

    // Not "nothing to release": it could not tell, and the answer says so.
    await expect(releasePushForSignOut()).resolves.toEqual({ ok: false, released: false });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('does not throw when reading the service worker itself throws (a sandboxed frame)', async () => {
    vi.stubGlobal('Notification', function Notification() {});
    vi.stubGlobal('PushManager', function PushManager() {});
    Object.defineProperty(navigator, 'serviceWorker', {
      get() { throw new DOMException('sandboxed', 'SecurityError'); },
      configurable: true,
    });

    await expect(releasePushForSignOut()).resolves.toEqual({ ok: false, released: false });
  });

  it.each([
    ['the database has not got the function', () => supabase.rpc.mockResolvedValue(NO_SUCH_FUNCTION)],
    ['the request itself fails', () => supabase.rpc.mockRejectedValue(new Error('Failed to fetch'))],
    ['the client answers nothing at all', () => supabase.rpc.mockReturnValue(undefined)],
  ])('still unsubscribes, and says the row stayed, when %s', async (_name, answer) => {
    const subscription = subscriptionOf();
    pushingBrowser(registrationOf(vi.fn(async () => subscription)));
    answer();

    await expect(releasePushForSignOut()).resolves.toEqual({ ok: false, released: true });
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['it unsubscribes', async () => true, true],
    ['it was already gone (the browser says false)', async () => false, false],
    ['the push service refuses', async () => { throw new Error('push service error'); }, false],
  ])('is released only when the browser unsubscribed it: %s', async (_name, unsubscribe, released) => {
    pushingBrowser(registrationOf(vi.fn(async () => subscriptionOf({ unsubscribe: vi.fn(unsubscribe) }))));
    supabase.rpc.mockResolvedValue(ROW_GONE);

    // The row is deleted whichever way the unsubscribe went: it is the
    // account's pings that must stop.
    await expect(releasePushForSignOut()).resolves.toEqual({ ok: true, released });
    expect(supabase.rpc).toHaveBeenCalledWith('delete_push_subscription', { p_endpoint: ENDPOINT });
  });
});

describe('disablePushSubscription', () => {
  it('unsubscribes the browser and deletes the row by its endpoint', async () => {
    const subscription = subscriptionOf();
    pushingBrowser(registrationOf(vi.fn(async () => subscription)));
    supabase.rpc.mockResolvedValue(ROW_GONE);

    await expect(disablePushSubscription()).resolves.toEqual({ ok: true });
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith('delete_push_subscription', { p_endpoint: ENDPOINT });
  });

  it('says when the server would not delete the row', async () => {
    pushingBrowser(registrationOf(vi.fn(async () => subscriptionOf())));
    supabase.rpc.mockResolvedValue(NO_SUCH_FUNCTION);

    await expect(disablePushSubscription()).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });

  it('does not throw when the browser refuses to unsubscribe, and still deletes the row', async () => {
    const subscription = subscriptionOf({ unsubscribe: vi.fn(async () => { throw new Error('push service error'); }) });
    pushingBrowser(registrationOf(vi.fn(async () => subscription)));
    supabase.rpc.mockResolvedValue(ROW_GONE);

    await expect(disablePushSubscription()).resolves.toEqual({ ok: true });
    expect(supabase.rpc).toHaveBeenCalledWith('delete_push_subscription', { p_endpoint: ENDPOINT });
  });

  it('does not throw when the browser will not say what it holds', async () => {
    pushingBrowser(registrationOf(vi.fn(async () => { throw new Error('InvalidStateError'); })));

    await expect(disablePushSubscription()).resolves.toEqual({ ok: false, reason: 'unavailable' });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('does not wait for a worker that is not there', async () => {
    // It used to wait on `ready`, which never settles with no worker
    // registered, and held the Pings switch busy for good.
    vi.useFakeTimers();
    pushingBrowser(undefined, { ready: NEVER() });

    await expect(disablePushSubscription()).resolves.toEqual({ ok: true });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('has nothing to do in a browser that cannot push', async () => {
    await expect(disablePushSubscription()).resolves.toEqual({ ok: true });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});

// Settings no longer offers the "Your turn" switch (nothing sends that ping
// yet), but the call still carries p_turn. PostgREST finds a function by the
// names it is sent, so a client that dropped an argument set_notification_prefs
// takes would be told the function does not exist, and every preference would
// stop saving. What is sent is held to the newest definition of the function.
describe('saveNotificationPrefs', () => {
  const sent = async (prefs) => {
    supabase.rpc.mockReset();
    supabase.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    await saveNotificationPrefs(prefs);
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    const [name, args] = supabase.rpc.mock.calls[0];
    expect(name).toBe('set_notification_prefs');
    return args;
  };

  it('sends exactly the arguments the newest set_notification_prefs takes', async () => {
    const definition = latestFunction('set_notification_prefs');
    expect(definition, 'no migration defines set_notification_prefs').not.toBeNull();
    const params = [...definition.head.matchAll(/\b(p_\w+)\s+[A-Za-z]/g)].map((match) => match[1]);
    expect(params, 'the parameters were not read out of the definition').toContain('p_turn');
    expect(Object.keys(await sent({ enabled: true })).sort()).toEqual([...params].sort());
  });

  it('sends the "Your turn" ping as on, unless the player turned it off', async () => {
    expect((await sent({ enabled: true, yourTurn: false })).p_turn).toBe(false);
    expect((await sent({ enabled: true, yourTurn: true })).p_turn).toBe(true);
    // A save that never had the switch in it does not turn the ping off.
    expect((await sent({ enabled: true })).p_turn).toBe(true);
  });
});

// A function the database has not got is the bar not being open yet. Any other
// failed call is worth another try, and the line for it must not say pings are
// not open (the page used to call both 'unavailable').
describe('a call that did not work, and a function that is not there', () => {
  const MISSING = [
    ['PostgREST has no such function', NO_SUCH_FUNCTION],
    ['PostgREST has no such table', { data: null, error: { code: 'PGRST205', message: 'relation not found' } }],
    ['Postgres has no such function', { data: null, error: { code: '42883', message: 'function does not exist' } }],
    ['Postgres has no such relation', { data: null, error: { code: '42P01', message: 'relation does not exist' } }],
    ['the gateway says 404', { data: null, error: { message: 'Not Found' }, status: 404 }],
  ];
  const FAILED = [
    ['the request never got there', FAILED_TO_FETCH],
    ['the server timed out', SERVER_ERROR],
    ['the session was refused', REFUSED_SESSION],
    ['an error with no code at all', { data: null, error: { message: 'boom' } }],
  ];

  describe('turning pings on', () => {
    beforeEach(() => {
      vi.stubEnv('VITE_VAPID_PUBLIC_KEY', 'A'.repeat(40));
      pushingBrowser(registrationOf(vi.fn(async () => subscriptionOf())));
      globalThis.Notification.requestPermission.mockResolvedValue('granted');
    });

    it.each(MISSING)('is unavailable when %s', async (_name, answer) => {
      supabase.rpc.mockResolvedValue(answer);
      await expect(enablePushSubscription()).resolves.toEqual({ ok: false, reason: 'unavailable' });
    });

    it.each(FAILED)('has failed, and is not said to be unavailable, when %s', async (_name, answer) => {
      supabase.rpc.mockResolvedValue(answer);
      await expect(enablePushSubscription()).resolves.toEqual({ ok: false, reason: 'failed' });
    });
  });

  describe('saving the switches', () => {
    it.each(MISSING)('is unavailable when %s', async (_name, answer) => {
      supabase.rpc.mockResolvedValue(answer);
      await expect(saveNotificationPrefs({ enabled: true })).resolves.toEqual({ ok: false, reason: 'unavailable' });
    });

    it.each(FAILED)('has failed, and is not said to be unavailable, when %s', async (_name, answer) => {
      supabase.rpc.mockResolvedValue(answer);
      await expect(saveNotificationPrefs({ enabled: true })).resolves.toEqual({ ok: false, reason: 'failed' });
    });

    it('is unavailable for an answer that is not an answer', async () => {
      for (const data of [null, undefined, 'ok', 7]) {
        supabase.rpc.mockResolvedValue({ data, error: null });
        // eslint-disable-next-line no-await-in-loop
        await expect(saveNotificationPrefs({ enabled: true }), String(data)).resolves.toEqual({ ok: false, reason: 'unavailable' });
      }
    });
  });
});

// The Pings switch has one line for each reason a refusal arrives with
// (copy.js). What arrives is derived here from the code that gives it and the
// SQL that answers, so a reason added on either side without a line fails.
describe('the reasons a refusal arrives with', () => {
  const MIGRATIONS = resolve(__dirname, '../../../supabase/migrations');
  const KEY = 'A'.repeat(40);
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';

  // The reasons save_push_subscription can answer, read from the newest
  // migration that defines it.
  const serverReasons = () => {
    const defines = /FUNCTION\s+public\.save_push_subscription\s*\(/i;
    const files = readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort();
    const defining = files.filter((name) => defines.test(readFileSync(resolve(MIGRATIONS, name), 'utf8')));
    const body = readFileSync(resolve(MIGRATIONS, defining[defining.length - 1]), 'utf8').replace(/--.*$/gm, '');
    const fromThere = body.slice(body.search(defines));
    return [...new Set([...fromThere.matchAll(/'reason',\s*'([a-z_]+)'/g)].map((match) => match[1]))];
  };

  // The reason enablePushSubscription gives when `setup` has been done.
  const reasonFor = async (setup) => {
    setup();
    return (await enablePushSubscription()).reason;
  };

  it('has a line for each one the page gives and each one the account answers, and none for any other', async () => {
    const reasons = {
      noKey: await reasonFor(() => vi.stubEnv('VITE_VAPID_PUBLIC_KEY', '')),
      noPush: await reasonFor(() => vi.stubEnv('VITE_VAPID_PUBLIC_KEY', KEY)),
      iosTab: await reasonFor(() => Object.defineProperty(navigator, 'userAgent', { value: IPHONE, configurable: true })),
    };
    delete navigator.userAgent;
    reasons.denied = await reasonFor(() => {
      pushingBrowser(registrationOf(vi.fn(async () => subscriptionOf())));
      globalThis.Notification.requestPermission.mockResolvedValue('denied');
    });
    reasons.unavailable = await reasonFor(() => {
      globalThis.Notification.requestPermission.mockResolvedValue('granted');
      supabase.rpc.mockResolvedValue(NO_SUCH_FUNCTION);
    });
    reasons.failed = await reasonFor(() => {
      supabase.rpc.mockResolvedValue(FAILED_TO_FETCH);
    });
    expect(reasons).toEqual({
      noKey: 'unsupported', noPush: 'unsupported', iosTab: 'install', denied: 'denied', unavailable: 'unavailable',
      failed: 'failed',
    });

    const server = serverReasons();
    // What this test was written against. The table covers them for as long
    // as the SQL still gives them; one it stops giving would fail below, as a
    // line nothing arrives with.
    expect(server).toEqual(expect.arrayContaining(['slow', 'missing', 'unsupported']));

    const arriving = new Set([...Object.values(reasons), ...server]);
    expect([...arriving].sort()).toEqual(Object.keys(PUSH_NOTES).sort());
  });

  it('hands on what the account answers, reason and all', async () => {
    vi.stubEnv('VITE_VAPID_PUBLIC_KEY', KEY);
    pushingBrowser(registrationOf(vi.fn(async () => subscriptionOf())));

    for (const reason of serverReasons()) {
      supabase.rpc.mockResolvedValue({ data: { ok: false, reason }, error: null });
      await expect(enablePushSubscription(), reason).resolves.toEqual({ ok: false, reason });
    }
    supabase.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    await expect(enablePushSubscription()).resolves.toEqual({ ok: true, endpoint: ENDPOINT });
  });
});

// Signing out lets this browser's subscription go and leaves the account's own
// pings switch on, so a sign-in that finds the switch on has to put the
// subscription back: with no prompt, and no more often than the account's
// pace allows. What it says it will not do is pinned here path by path, and
// the marker that spares it the saves is pinned from both ends: written by
// turning pings on and by the re-arm itself, removed by every release.
const USER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '22222222-2222-4222-8222-222222222222';
const OTHER_ENDPOINT = 'https://updates.push.services.mozilla.com/wpush/v2/device-two';
const VAPID_KEY = 'A'.repeat(40);
const KEYS = { p256dh: 'p256dh-key-0001', auth: 'auth-key-0001' };
const SAVED = { data: { ok: true }, error: null };
const SESSION = { data: { session: { user: { id: USER } } } };
const NOW = new Date('2026-12-12T12:00:00.000Z');
const IPHONE_TAB = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';

// A subscription whose endpoint is the one asked for, all the way through.
const subscriptionAt = (endpoint) => subscriptionOf({ endpoint, toJSON: () => ({ endpoint, keys: KEYS }) });

// A browser that has been given the permission, holding `held` (nothing, with
// null) and handing out `given` when asked to subscribe. Returns its push
// manager, whose calls are what the tests read.
const armedBrowser = ({
  held = subscriptionAt(ENDPOINT), given = subscriptionAt(ENDPOINT), workers, permission = 'granted',
} = {}) => {
  vi.stubEnv('VITE_VAPID_PUBLIC_KEY', VAPID_KEY);
  const pushManager = {
    getSubscription: vi.fn(async () => held),
    subscribe: vi.fn(async () => given),
  };
  pushingBrowser({ pushManager }, workers);
  globalThis.Notification.permission = permission;
  return pushManager;
};

const stored = () => JSON.parse(localStorage.getItem(PUSH_MARKER_KEY));
const keep = (over = {}) => localStorage.setItem(
  PUSH_MARKER_KEY,
  JSON.stringify({ uid: USER, endpoint: ENDPOINT, at: NOW.getTime(), ...over }),
);
const saveCall = (endpoint = ENDPOINT) => [
  'save_push_subscription',
  { p_endpoint: endpoint, p_p256dh: KEYS.p256dh, p_auth: KEYS.auth },
];
const refuseStorage = () => { throw new DOMException('denied', 'SecurityError'); };
// jsdom queues its `storage` event on a zero-delay timer of its own for every
// write to the storage, so the clock is moved by nothing before looking: what
// is left after that is a timer someone set to wait longer, a deadline that was
// not cleared.
const timersLeft = async () => {
  await vi.advanceTimersByTimeAsync(0);
  return vi.getTimerCount();
};

const deferred = () => {
  let answer;
  const promise = new Promise((resolve) => { answer = resolve; });
  return { promise, answer };
};

// A browser and an account in which one step is slow. A re-arm waits there
// until `answer` hands it what it asked for; every other call, a release's own
// included, is answered at once. `reached` says the slow step is in progress,
// and `answer` is the one that comes after the player has moved on: nothing
// held (so the next step would subscribe), a subscription (so it would save),
// or a save that went through (so it would mark).
const SLOW_STEPS = ['getSubscription', 'subscribe', 'the save'];
const slowAt = (step) => {
  const late = deferred();
  if (step === 'getSubscription') {
    const pushManager = armedBrowser({ held: null });
    pushManager.getSubscription.mockReturnValueOnce(late.promise);
    return {
      pushManager,
      reached: () => expect(pushManager.getSubscription).toHaveBeenCalledTimes(1),
      answer: () => late.answer(null),
    };
  }
  if (step === 'subscribe') {
    const pushManager = armedBrowser({ held: null });
    pushManager.subscribe.mockReturnValueOnce(late.promise);
    return {
      pushManager,
      reached: () => expect(pushManager.subscribe).toHaveBeenCalledTimes(1),
      answer: () => late.answer(subscriptionAt(OTHER_ENDPOINT)),
    };
  }
  const pushManager = armedBrowser();
  supabase.rpc.mockReturnValueOnce(late.promise);
  return {
    pushManager,
    reached: () => expect(supabase.rpc).toHaveBeenCalledTimes(1),
    answer: () => late.answer(SAVED),
  };
};

describe('re-arming an account that has pings on', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    supabase.rpc.mockResolvedValue(SAVED);
    supabase.auth.getSession.mockReset().mockResolvedValue(SESSION);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('keeps one marker per browser, and saves no more than twice a day', () => {
    expect(PUSH_MARKER_KEY).toBe('terrible-teddies-push-registered');
    expect(REARM_EVERY_MS).toBe(12 * 60 * 60 * 1000);
  });

  describe('rearmPushSubscription', () => {
    afterEach(() => {
      // Whatever path a test took, the player was never asked for anything.
      const asked = globalThis.Notification?.requestPermission;
      if (asked) expect(asked).not.toHaveBeenCalled();
    });

    describe('leaves everything alone', () => {
      // Nothing was looked up, subscribed or saved.
      const untouched = async (pushManager) => {
        expect(pushManager.getSubscription).not.toHaveBeenCalled();
        expect(pushManager.subscribe).not.toHaveBeenCalled();
        expect(supabase.rpc).not.toHaveBeenCalled();
        expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
        expect(await timersLeft()).toBe(0);
      };

      it.each([
        ['no options at all', undefined],
        ['null', null],
        ['no userId', {}],
        ['an empty userId', { userId: '' }],
        ['a userId that is not text', { userId: 42 }],
      ])('with no account to put it on (%s)', async (_name, options) => {
        const pushManager = armedBrowser();

        await expect(rearmPushSubscription(options)).resolves.toEqual({ ok: true, rearmed: false, reason: 'no-user' });
        expect(navigator.serviceWorker.getRegistration).not.toHaveBeenCalled();
        await untouched(pushManager);
      });

      it('where pings are not switched on for the bar (no VAPID key)', async () => {
        const pushManager = armedBrowser();
        vi.stubEnv('VITE_VAPID_PUBLIC_KEY', '');

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: false, reason: 'unsupported' });
        expect(navigator.serviceWorker.getRegistration).not.toHaveBeenCalled();
        await untouched(pushManager);
      });

      it.each([
        ['Notification', ['Notification']],
        ['PushManager', ['PushManager']],
        ['a service worker', ['serviceWorker']],
      ])('in a browser with no %s', async (_name, lacks) => {
        vi.stubEnv('VITE_VAPID_PUBLIC_KEY', VAPID_KEY);
        const pushManager = { getSubscription: vi.fn(), subscribe: vi.fn() };
        pushingBrowser({ pushManager }, {}, lacks);
        if (globalThis.Notification) globalThis.Notification.permission = 'granted';

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: false, reason: 'unsupported' });
        await untouched(pushManager);
      });

      it('in a browser with no push at all (jsdom)', async () => {
        vi.stubEnv('VITE_VAPID_PUBLIC_KEY', VAPID_KEY);

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: false, reason: 'unsupported' });
        expect(supabase.rpc).not.toHaveBeenCalled();
      });

      it('on an iPhone tab that is not on the Home Screen', async () => {
        const pushManager = armedBrowser();
        Object.defineProperty(navigator, 'userAgent', { value: IPHONE_TAB, configurable: true });

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: false, reason: 'install' });
        await untouched(pushManager);
      });

      it.each(['default', 'denied'])('while the permission is %s, which subscribing would ask about', async (permission) => {
        const pushManager = armedBrowser({ held: null, permission });

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: false, reason: 'permission' });
        expect(navigator.serviceWorker.getRegistration).not.toHaveBeenCalled();
        await untouched(pushManager);
      });

      it('when no worker is registered, without waiting for `ready`, which never settles then', async () => {
        vi.stubEnv('VITE_VAPID_PUBLIC_KEY', VAPID_KEY);
        pushingBrowser(undefined, { ready: NEVER() });
        globalThis.Notification.permission = 'granted';

        // No clock is moved: an answer that waited on `ready` would never come.
        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: false, reason: 'no-worker' });
        expect(supabase.rpc).not.toHaveBeenCalled();
        expect(await timersLeft()).toBe(0);
      });

      it('when the browser has no lookup for the registration, and still does not wait for `ready`', async () => {
        vi.stubEnv('VITE_VAPID_PUBLIC_KEY', VAPID_KEY);
        pushingBrowser(undefined, { getRegistration: undefined, ready: NEVER() });
        globalThis.Notification.permission = 'granted';

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: false, reason: 'no-worker' });
        expect(supabase.rpc).not.toHaveBeenCalled();
      });
    });

    describe('puts the subscription back', () => {
      it('by saving the one the browser holds, when nothing has been saved for the account', async () => {
        const pushManager = armedBrowser();

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
        expect(pushManager.subscribe).not.toHaveBeenCalled();
        expect(supabase.rpc).toHaveBeenCalledTimes(1);
        expect(supabase.rpc).toHaveBeenCalledWith(...saveCall());
        expect(stored()).toEqual({ uid: USER, endpoint: ENDPOINT, at: NOW.getTime() });
        expect(await timersLeft()).toBe(0);
      });

      it('by subscribing, on the permission it already has, when the browser holds none, and saving that', async () => {
        const pushManager = armedBrowser({ held: null, given: subscriptionAt(OTHER_ENDPOINT) });

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
        expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
        // 30 bytes: the 40 characters of the key, decoded.
        expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: new Uint8Array(30) });
        expect(supabase.rpc).toHaveBeenCalledTimes(1);
        expect(supabase.rpc).toHaveBeenCalledWith(...saveCall(OTHER_ENDPOINT));
        expect(stored()).toEqual({ uid: USER, endpoint: OTHER_ENDPOINT, at: NOW.getTime() });
      });

      it('and a player who signs out and back in on the same push endpoint gets a save, not a skip', async () => {
        // Sign-out removes the marker whatever the browser goes on to say, so a
        // push service that hands the same endpoint back to the next subscribe
        // cannot make the account's deleted row look fresh.
        armedBrowser();
        keep();
        supabase.rpc.mockResolvedValue(ROW_GONE);
        await releasePushForSignOut();
        supabase.rpc.mockReset().mockResolvedValue(SAVED);

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
        expect(supabase.rpc).toHaveBeenCalledWith(...saveCall());
      });
    });

    describe('for a session that began before push was let go of', () => {
      it('does nothing once the sign-out release has run, whenever its answer arrives', async () => {
        const pushManager = armedBrowser({ held: null });
        supabase.rpc.mockResolvedValue(ROW_GONE);
        // The runtime takes the mark when the account signs in...
        const since = letGoMark();
        // ...and the player signs out before the account's prefs have answered.
        await releasePushForSignOut();
        supabase.rpc.mockReset().mockResolvedValue(SAVED);
        // The release looked at what the browser held; nothing after it may.
        const looked = pushManager.getSubscription.mock.calls.length;

        // The late answer asks for the subscription back: refused, with nothing
        // looked up, subscribed or saved.
        await expect(rearmPushSubscription({ userId: USER, since })).resolves.toEqual({ ok: true, rearmed: false, reason: 'let-go' });
        expect(pushManager.getSubscription).toHaveBeenCalledTimes(looked);
        expect(pushManager.subscribe).not.toHaveBeenCalled();
        expect(supabase.rpc).not.toHaveBeenCalled();
        expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
      });

      it('does nothing once Pings were turned off', async () => {
        const pushManager = armedBrowser();
        supabase.rpc.mockResolvedValue(ROW_GONE);
        const since = letGoMark();
        await disablePushSubscription();
        supabase.rpc.mockReset().mockResolvedValue(SAVED);

        await expect(rearmPushSubscription({ userId: USER, since })).resolves.toEqual({ ok: true, rearmed: false, reason: 'let-go' });
        expect(pushManager.subscribe).not.toHaveBeenCalled();
        expect(supabase.rpc).not.toHaveBeenCalled();
      });

      it('puts it back for a session that began after the release: that is what a sign-in is for', async () => {
        armedBrowser();
        supabase.rpc.mockResolvedValue(ROW_GONE);
        await releasePushForSignOut();
        supabase.rpc.mockReset().mockResolvedValue(SAVED);

        const since = letGoMark();
        await expect(rearmPushSubscription({ userId: USER, since })).resolves.toEqual({ ok: true, rearmed: true });
        expect(supabase.rpc).toHaveBeenCalledWith(...saveCall());
      });

      it('is what it was when no mark is given: the call began just now', async () => {
        armedBrowser();
        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
        await expect(rearmPushSubscription({ userId: USER, since: 'yesterday' })).resolves.toMatchObject({ ok: true });
      });
    });

    describe('keeps to the marker of the last save', () => {
      it('and makes no call at all while it is for this account and this endpoint and is fresh', async () => {
        const pushManager = armedBrowser();
        keep({ at: NOW.getTime() - 60_000 });

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: false, reason: 'fresh' });
        expect(supabase.rpc).not.toHaveBeenCalled();
        expect(pushManager.subscribe).not.toHaveBeenCalled();
        // A skip is not a save: the marker is as it was, so the day's clock runs on.
        expect(stored().at).toBe(NOW.getTime() - 60_000);
      });

      it.each([
        ['just made', 0, true],
        ['a moment under the limit', REARM_EVERY_MS - 1, true],
        ['exactly the limit', REARM_EVERY_MS, true],
        ['a moment past the limit', REARM_EVERY_MS + 1, false],
        ['days old', 3 * REARM_EVERY_MS, false],
      ])('treats a marker %s as %s', async (_name, age, fresh) => {
        armedBrowser();
        keep({ at: NOW.getTime() - age });

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual(
          fresh ? { ok: true, rearmed: false, reason: 'fresh' } : { ok: true, rearmed: true },
        );
        expect(supabase.rpc).toHaveBeenCalledTimes(fresh ? 0 : 1);
        // A save renews the marker; a skip leaves it.
        expect(stored().at).toBe(fresh ? NOW.getTime() - age : NOW.getTime());
      });

      it('and does not trust a marker dated after now, which a clock set back would leave', async () => {
        armedBrowser();
        keep({ at: NOW.getTime() + 1 });

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
        expect(stored().at).toBe(NOW.getTime());
      });

      it('saves again for another account, and the marker then names this one', async () => {
        armedBrowser();
        keep({ uid: OTHER_USER });

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
        expect(supabase.rpc).toHaveBeenCalledWith(...saveCall());
        expect(stored()).toEqual({ uid: USER, endpoint: ENDPOINT, at: NOW.getTime() });
      });

      it('saves again when the push service has rotated the endpoint, and the marker then names the new one', async () => {
        armedBrowser({ held: subscriptionAt(OTHER_ENDPOINT) });
        keep({ endpoint: ENDPOINT });

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
        expect(supabase.rpc).toHaveBeenCalledWith(...saveCall(OTHER_ENDPOINT));
        expect(stored()).toEqual({ uid: USER, endpoint: OTHER_ENDPOINT, at: NOW.getTime() });
      });

      it.each([
        ['text that is not JSON', 'not json'],
        ['JSON of the wrong kind', '[]'],
        ['null', 'null'],
        ['an empty object', '{}'],
        ['no time', JSON.stringify({ uid: USER, endpoint: ENDPOINT })],
        ['a time that is text', JSON.stringify({ uid: USER, endpoint: ENDPOINT, at: 'yesterday' })],
        // Would pass for a number in the age arithmetic, so only the shape check stops it.
        ['a time that is a number written as text', JSON.stringify({ uid: USER, endpoint: ENDPOINT, at: String(NOW.getTime()) })],
        ['an account that is not text', JSON.stringify({ uid: 7, endpoint: ENDPOINT, at: NOW.getTime() })],
        ['an endpoint that is not text', JSON.stringify({ uid: USER, endpoint: null, at: NOW.getTime() })],
      ])('saves, and writes a marker that can be read, over %s', async (_name, raw) => {
        armedBrowser();
        localStorage.setItem(PUSH_MARKER_KEY, raw);

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
        expect(stored()).toEqual({ uid: USER, endpoint: ENDPOINT, at: NOW.getTime() });
      });
    });

    describe('when the save does not land', () => {
      const stale = () => NOW.getTime() - 2 * REARM_EVERY_MS;

      it.each([
        ['the database has not got the function', NO_SUCH_FUNCTION, 'unavailable'],
        ['the account said it is too soon', { data: { ok: false, reason: 'slow' }, error: null }, 'slow'],
        ['the account said the subscription is no use', { data: { ok: false, reason: 'missing' }, error: null }, 'missing'],
        ['the account said the push service is not one it sends through', { data: { ok: false, reason: 'unsupported' }, error: null }, 'unsupported'],
        ['the account gave a reason this page has not met', { data: { ok: false, reason: 'capped' }, error: null }, 'capped'],
        ['the account said no without a reason', { data: { ok: false }, error: null }, 'unavailable'],
        ['the account answered nothing', { data: null, error: null }, 'unavailable'],
        ['the account answered something that is not an answer', { data: 'ok', error: null }, 'unavailable'],
        ['the account said ok in a way that is not true', { data: { ok: 1 }, error: null }, 'unavailable'],
      ])('says so, leaves no marker, and does not throw, when %s', async (_name, answer, reason) => {
        armedBrowser();
        supabase.rpc.mockResolvedValue(answer);

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: false, rearmed: false, reason });
        expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
      });

      it.each([
        ['the request itself fails', () => supabase.rpc.mockRejectedValue(new Error('Failed to fetch'))],
        ['the client answers nothing at all', () => supabase.rpc.mockReturnValue(undefined)],
      ])('says so and does not throw when %s', async (_name, answer) => {
        armedBrowser();
        answer();

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: false, rearmed: false, reason: 'failed' });
        expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
      });

      it('does not renew an old marker, so the next call tries again', async () => {
        armedBrowser();
        keep({ at: stale() });
        supabase.rpc.mockResolvedValue({ data: { ok: false, reason: 'slow' }, error: null });

        await rearmPushSubscription({ userId: USER });

        expect(stored().at).toBe(stale());
        supabase.rpc.mockResolvedValue(SAVED);
        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
        expect(supabase.rpc).toHaveBeenCalledTimes(2);
      });
    });

    describe('never throws', () => {
      it.each([
        ['the lookup of the registration rejects', () => {
          vi.stubEnv('VITE_VAPID_PUBLIC_KEY', VAPID_KEY);
          pushingBrowser(undefined, { getRegistration: vi.fn(async () => { throw new Error('SecurityError'); }) });
          globalThis.Notification.permission = 'granted';
        }],
        ['getSubscription rejects', () => armedBrowser().getSubscription.mockRejectedValue(new Error('InvalidStateError'))],
        ['getSubscription throws at once', () => armedBrowser().getSubscription.mockImplementation(() => { throw new Error('sync'); })],
        ['subscribe rejects (a push service that is switched off)', () => {
          armedBrowser({ held: null }).subscribe.mockRejectedValue(new Error('Registration failed - push service error'));
        }],
        ['the key the page was built with is not base64', () => {
          armedBrowser({ held: null });
          vi.stubEnv('VITE_VAPID_PUBLIC_KEY', '!'.repeat(40));
        }],
        ['the subscription cannot say what it is', () => {
          armedBrowser({ held: subscriptionOf({ toJSON: () => { throw new Error('no json'); } }) });
        }],
      ])('and says so, with nothing saved, when %s', async (_name, install) => {
        install();

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: false, rearmed: false, reason: 'failed' });
        expect(supabase.rpc).not.toHaveBeenCalled();
        expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
        expect(await timersLeft()).toBe(0);
      });

      it('when reading the service worker itself throws (a sandboxed frame)', async () => {
        vi.stubEnv('VITE_VAPID_PUBLIC_KEY', VAPID_KEY);
        vi.stubGlobal('Notification', Object.assign(function Notification() {}, { permission: 'granted' }));
        vi.stubGlobal('PushManager', function PushManager() {});
        Object.defineProperty(navigator, 'serviceWorker', {
          get() { throw new DOMException('sandboxed', 'SecurityError'); },
          configurable: true,
        });

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: false, rearmed: false, reason: 'failed' });
      });

      it('when reading the permission throws', async () => {
        armedBrowser();
        Object.defineProperty(globalThis.Notification, 'permission', {
          get() { throw new DOMException('denied', 'SecurityError'); },
          configurable: true,
        });

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: false, rearmed: false, reason: 'failed' });
        expect(supabase.rpc).not.toHaveBeenCalled();
      });

      it('and saves on every call, with no marker to go by, when the storage refuses every touch', async () => {
        armedBrowser();
        ['getItem', 'setItem', 'removeItem'].forEach((name) => vi.spyOn(Storage.prototype, name).mockImplementation(refuseStorage));

        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
        await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });

        expect(supabase.rpc).toHaveBeenCalledTimes(2);
      });

      it('and saves, with no marker to go by, when the storage object itself cannot be reached', async () => {
        armedBrowser();
        const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
        Object.defineProperty(window, 'localStorage', { configurable: true, get: refuseStorage });
        try {
          // Reaching it throws here too, which is the case being run.
          expect(() => localStorage).toThrow();

          await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
          await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
        } finally {
          Object.defineProperty(window, 'localStorage', descriptor);
        }
        expect(supabase.rpc).toHaveBeenCalledTimes(2);
      });
    });

    describe('is bounded', () => {
      // A call that waits on `hang` for good, given a deadline of `timeoutMs`.
      const hangs = (name, hang) => ({ name, hang });
      it.each([
        hangs('the lookup of the registration', () => {
          vi.stubEnv('VITE_VAPID_PUBLIC_KEY', VAPID_KEY);
          pushingBrowser(undefined, { getRegistration: NEVER });
          globalThis.Notification.permission = 'granted';
        }),
        hangs('getSubscription', () => armedBrowser().getSubscription.mockImplementation(NEVER)),
        hangs('subscribe', () => armedBrowser({ held: null }).subscribe.mockImplementation(NEVER)),
        hangs('the account', () => {
          armedBrowser();
          supabase.rpc.mockImplementation(NEVER);
        }),
      ])('and gives up at the deadline when $name never answers', async ({ hang }) => {
        hang();

        let settled = false;
        const rearm = rearmPushSubscription({ userId: USER, timeoutMs: 3000 });
        rearm.then(() => { settled = true; });
        await vi.advanceTimersByTimeAsync(2999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        await expect(rearm).resolves.toEqual({ ok: false, rearmed: false, reason: 'timeout' });
        // Nothing was saved, so no marker was written, and no timer outlives it.
        expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
        expect(await timersLeft()).toBe(0);
      });

      it('and waits REARM_TIMEOUT_MS when it is not told otherwise', async () => {
        armedBrowser().getSubscription.mockImplementation(NEVER);

        let settled = false;
        const rearm = rearmPushSubscription({ userId: USER });
        rearm.then(() => { settled = true; });
        await vi.advanceTimersByTimeAsync(REARM_TIMEOUT_MS - 1);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        await expect(rearm).resolves.toEqual({ ok: false, rearmed: false, reason: 'timeout' });
      });

      it('and leaves no timer running once the work has answered first', async () => {
        armedBrowser();

        await rearmPushSubscription({ userId: USER });

        expect(await timersLeft()).toBe(0);
      });

      // A call that has told its caller it timed out goes no further: the
      // account signed in by the time a slow answer arrives may not be the one
      // it began for, and the session that asked for it may be over.
      it.each(SLOW_STEPS)('and does nothing more when %s answers after the deadline', async (step) => {
        const { pushManager, reached, answer } = slowAt(step);
        const rearm = rearmPushSubscription({ userId: USER, timeoutMs: 3000 });
        await vi.advanceTimersByTimeAsync(0);
        reached();
        await vi.advanceTimersByTimeAsync(3000);
        await expect(rearm).resolves.toEqual({ ok: false, rearmed: false, reason: 'timeout' });
        const subscribed = pushManager.subscribe.mock.calls.length;
        const saved = supabase.rpc.mock.calls.length;

        answer();
        await vi.advanceTimersByTimeAsync(0);

        expect(pushManager.subscribe).toHaveBeenCalledTimes(subscribed);
        expect(supabase.rpc).toHaveBeenCalledTimes(saved);
        expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
        expect(await timersLeft()).toBe(0);
      });
    });
  });

  describe('turning pings on', () => {
    // The Settings switch asks for the permission, so this is the one place a
    // request for it is expected.
    const turnOn = () => enablePushSubscription();

    it('leaves the marker for the account that is signed in, as the re-arm would', async () => {
      armedBrowser();

      await expect(turnOn()).resolves.toEqual({ ok: true, endpoint: ENDPOINT });

      await vi.waitFor(() => expect(stored()).toEqual({ uid: USER, endpoint: ENDPOINT, at: NOW.getTime() }));
    });

    it('so that a sign-in right after has nothing to save', async () => {
      armedBrowser();
      await turnOn();
      await vi.waitFor(() => expect(stored()).not.toBeNull());
      supabase.rpc.mockClear();

      await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: false, reason: 'fresh' });
      expect(supabase.rpc).not.toHaveBeenCalled();
    });

    it.each([
      ['the database has not got the function', NO_SUCH_FUNCTION],
      ['the account said it is too soon', { data: { ok: false, reason: 'slow' }, error: null }],
      ['the account said the push service is not one it sends through', { data: { ok: false, reason: 'unsupported' }, error: null }],
      ['the account answered nothing', { data: null, error: null }],
    ])('leaves no marker when %s', async (_name, answer) => {
      armedBrowser();
      supabase.rpc.mockResolvedValue(answer);

      await turnOn();
      await vi.advanceTimersByTimeAsync(0);

      expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
      expect(supabase.auth.getSession).not.toHaveBeenCalled();
    });

    it('leaves no marker when the browser said no', async () => {
      armedBrowser();
      globalThis.Notification.requestPermission.mockResolvedValue('denied');

      await expect(turnOn()).resolves.toEqual({ ok: false, reason: 'denied' });
      await vi.advanceTimersByTimeAsync(0);

      expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
    });

    it.each([
      ['there is no session', () => supabase.auth.getSession.mockResolvedValue({ data: { session: null } })],
      ['the session has no account in it', () => supabase.auth.getSession.mockResolvedValue({ data: { session: {} } })],
      ['the client answers nothing', () => supabase.auth.getSession.mockResolvedValue(undefined)],
      ['the session cannot be read', () => supabase.auth.getSession.mockRejectedValue(new Error('storage'))],
    ])('names no account it cannot name, and answers as before, when %s', async (_name, install) => {
      armedBrowser();
      install();

      await expect(turnOn()).resolves.toEqual({ ok: true, endpoint: ENDPOINT });
      await vi.advanceTimersByTimeAsync(0);

      expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
    });

    it('does not make the switch wait for the session', async () => {
      armedBrowser();
      supabase.auth.getSession.mockImplementation(NEVER);

      // Awaited without moving a clock: a switch that waited would not answer.
      await expect(turnOn()).resolves.toEqual({ ok: true, endpoint: ENDPOINT });
    });

    it('answers as before when the storage refuses the marker', async () => {
      armedBrowser();
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuseStorage);

      await expect(turnOn()).resolves.toEqual({ ok: true, endpoint: ENDPOINT });
      await vi.advanceTimersByTimeAsync(0);
    });
  });

  // Letting go of the subscription takes the marker with it, whichever way
  // the rest of it goes: after a release nothing is registered for this device.
  describe.each([
    ['the sign-out release', () => releasePushForSignOut()],
    ['turning pings off', () => disablePushSubscription()],
  ])('%s', (_name, letGo) => {
    const remains = () => localStorage.getItem(PUSH_MARKER_KEY);

    it('removes the marker when it lets the subscription go', async () => {
      pushingBrowser(registrationOf(vi.fn(async () => subscriptionAt(ENDPOINT))));
      supabase.rpc.mockResolvedValue(ROW_GONE);
      keep();

      await letGo();

      expect(remains()).toBeNull();
    });

    it('removes it when the account will not take the delete', async () => {
      pushingBrowser(registrationOf(vi.fn(async () => subscriptionAt(ENDPOINT))));
      supabase.rpc.mockResolvedValue(NO_SUCH_FUNCTION);
      keep();

      await letGo();

      expect(remains()).toBeNull();
    });

    it('removes it when the browser will not say what it holds', async () => {
      pushingBrowser(registrationOf(vi.fn(async () => { throw new Error('InvalidStateError'); })));
      keep();

      await letGo();

      expect(remains()).toBeNull();
    });

    it('removes it when no worker is registered', async () => {
      pushingBrowser(undefined, { ready: NEVER() });
      keep();

      await letGo();

      expect(remains()).toBeNull();
    });

    it('removes it in a browser that cannot push', async () => {
      keep();

      await letGo();

      expect(remains()).toBeNull();
    });

    it('removes it for any account, not only the one letting go', async () => {
      keep({ uid: OTHER_USER });

      await letGo();

      expect(remains()).toBeNull();
    });

    it('leaves nothing to remove alone, and does not throw, when the storage refuses', async () => {
      pushingBrowser(registrationOf(vi.fn(async () => subscriptionAt(ENDPOINT))));
      supabase.rpc.mockResolvedValue(ROW_GONE);
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(refuseStorage);

      await expect(letGo()).resolves.toMatchObject({ ok: true });
    });

    // A re-arm that was still working when push was let go of belongs to what
    // has just ended: saving after it would put back what it took away.
    it.each(SLOW_STEPS)('stops a re-arm that is waiting on %s, which then subscribes, saves and marks nothing', async (step) => {
      const { pushManager, reached, answer } = slowAt(step);
      const rearm = rearmPushSubscription({ userId: USER });
      await vi.advanceTimersByTimeAsync(0);
      reached();

      await letGo();
      const subscribed = pushManager.subscribe.mock.calls.length;
      const saved = supabase.rpc.mock.calls.length;
      answer();

      await expect(rearm).resolves.toEqual({ ok: true, rearmed: false, reason: 'let-go' });
      expect(pushManager.subscribe).toHaveBeenCalledTimes(subscribed);
      expect(supabase.rpc).toHaveBeenCalledTimes(saved);
      expect(remains()).toBeNull();
    });

    it('does not hold back a re-arm that begins after it', async () => {
      const pushManager = armedBrowser();
      await letGo();
      supabase.rpc.mockClear();

      await expect(rearmPushSubscription({ userId: USER })).resolves.toEqual({ ok: true, rearmed: true });
      expect(supabase.rpc).toHaveBeenCalledWith(...saveCall());
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      expect(stored()).toEqual({ uid: USER, endpoint: ENDPOINT, at: NOW.getTime() });
    });
  });

  it('removes the marker at once on a sign-out, not at its deadline, when the push service never answers', async () => {
    pushingBrowser(registrationOf(vi.fn(async () => subscriptionOf({ unsubscribe: NEVER }))));
    supabase.rpc.mockResolvedValue(ROW_GONE);
    keep();

    const release = releasePushForSignOut({ timeoutMs: 3000 });

    // Before anything has had the chance to answer or to give up.
    expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
    await vi.advanceTimersByTimeAsync(3000);
    await release;
  });

  it('stops a re-arm at once on a sign-out, not at its deadline, when the push service never answers', async () => {
    const { pushManager, reached, answer } = slowAt('the save');
    const rearm = rearmPushSubscription({ userId: USER });
    await vi.advanceTimersByTimeAsync(0);
    reached();
    // The release meets a subscription whose unsubscribe never comes back.
    pushManager.getSubscription.mockResolvedValue(subscriptionOf({ unsubscribe: NEVER }));

    const release = releasePushForSignOut({ timeoutMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);
    await expect(release).resolves.toMatchObject({ timedOut: true });
    const saved = supabase.rpc.mock.calls.length;
    answer();

    await expect(rearm).resolves.toEqual({ ok: true, rearmed: false, reason: 'let-go' });
    expect(supabase.rpc).toHaveBeenCalledTimes(saved);
    expect(localStorage.getItem(PUSH_MARKER_KEY)).toBeNull();
  });
});
