import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../supabase.js', () => ({ supabase: { rpc: vi.fn() } }));

import { supabase } from '../supabase.js';
import {
  disablePushSubscription, enablePushSubscription, releasePushForSignOut,
} from './client.js';
import { PUSH_NOTES } from './copy.js';

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-one';
const ROW_GONE = { data: { ok: true }, error: null };
// What PostgREST answers for a function the database does not have yet: the
// page ships when the work is merged and the SQL when the owner applies it.
const NO_SUCH_FUNCTION = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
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
    expect(reasons).toEqual({
      noKey: 'unsupported', noPush: 'unsupported', iosTab: 'install', denied: 'denied', unavailable: 'unavailable',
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
