import { vi } from 'vitest';
import { CONSENT_KEY, consentRecord } from '@/lib/consent';

// The real posthog-js, started by initializePostHog with the app's own
// config. Nothing reaches the network (fetch, XHR and sendBeacon are stood
// in for); what the SDK would send is read where it leaves our hands: each
// event as it comes out of before_send ('eventCaptured'), and every request
// the SDK hands to its transport (_send_request), which is also where the
// requests that never pass through before_send go.
const ORIGIN = 'http://localhost:3000';
const UID = '11111111-2222-3333-4444-555555555555';
const SLIP = '0f8fad5b-d9cb-469f-a165-70867728950e';
// A guest on a friend's invite and a duel link, carrying every other code a
// shared link can bring, a campaign tag, an ad click id, and the tokens an
// email-confirmation landing holds until supabase-js clears them; arrived
// from a server-rendered /duel/<code> page ("Your move" is a same-origin link).
const ARRIVAL = '/?friend=inv12345&duel=DUELCODE&pub=PUBCODE1&replay=REPLAY99'
  + `&slip=${SLIP}&utm_source=share&utm_medium=pull&gclid=G1CLICK`
  + '#access_token=eyJhbGciOi.JWT.SIG&refresh_token=rt_secret&type=signup';
const REFERRER = `${ORIGIN}/duel/a1b2c3d4e5`;
const SECRETS = ['inv12345', 'DUELCODE', 'PUBCODE1', 'REPLAY99', SLIP, 'G1CLICK', 'a1b2c3d4e5', 'access_token', 'eyJhbGciOi', 'rt_secret'];
const TOKENS = ['access_token', 'eyJhbGciOi', 'rt_secret'];


const clearCookies = () => {
  for (const cookie of document.cookie.split(';')) {
    const name = cookie.split('=')[0].trim();
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  }
};

beforeAll(() => {
  globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 }));
  window.fetch = globalThis.fetch;
  window.XMLHttpRequest = class {
    open() {}
    send() {}
    setRequestHeader() {}
    addEventListener() {}
  };
  Object.defineProperty(window.navigator, 'sendBeacon', { value: vi.fn(() => true), configurable: true });
});

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
  clearCookies();
  localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_privacy_test');
  // In a dev build analytics.js opts the SDK out of capturing (loaded()).
  vi.stubEnv('DEV', false);
  Object.defineProperty(document, 'referrer', { value: REFERRER, configurable: true });
  window.history.replaceState({}, '', ARRIVAL);
});

// The page is reloaded or left. The SDK writes down what it has not yet saved
// (its saves run a moment behind, see analytics.js).
const leavePage = () => window.dispatchEvent(new Event('pagehide'));

afterEach(() => {
  leavePage();
  vi.unstubAllEnvs();
  vi.doUnmock('posthog-js');
  window.history.replaceState({}, '', '/');
});

// One page load: the app's analytics module and the SDK as a fresh page has
// them, started, with what leaves it recorded. `before` is handed the
// analytics module while the SDK is still loading. `start` and `dropQueued`
// are the module's initializePostHog and dropQueuedAnalytics, as the consent
// choices in the banner and Settings call them.
const boot = async (before) => {
  leavePage();
  vi.resetModules();
  // A new SDK instance over whatever the last one left in localStorage and
  // the cookie, as a reload has. (The package itself is loaded once per
  // file, so its default instance would otherwise carry over.)
  vi.doMock('posthog-js', async (importOriginal) => {
    const actual = await importOriginal();
    return { ...actual, default: new actual.PostHog() };
  });
  const mod = await import('./analytics');
  const { default: posthog } = await import('posthog-js');
  const events = [];
  posthog.on('eventCaptured', (event) => events.push(event));
  const handed = vi.spyOn(posthog, '_send_request');
  before?.(mod.default);
  await mod.initializePostHog();
  const leaving = () => JSON.stringify({
    events,
    requests: handed.mock.calls.map(([options]) => ({ url: options.url, data: options.data })),
  });
  return {
    analytics: mod.default, posthog, events, handed, leaving,
    start: mod.initializePostHog, dropQueued: mod.dropQueuedAnalytics,
  };
};

// The flags request goes out after a 5 ms debounce.
const settle = () => new Promise((resolve) => { setTimeout(resolve, 50); });

describe('what PostHog is sent about the address', () => {
  it('carries no code, token or path code from the address or the referrer', async () => {
    const { analytics, events, leaving } = await boot();
    analytics.trackEvent('practice_start', { first: true, via: 'duel' });
    analytics.identify(UID);
    await settle();

    const sent = leaving();
    expect(SECRETS.filter((secret) => sent.includes(secret))).toEqual([]);

    // What is left still says where the visit came in: the page, its
    // campaign tag, and the route of the page that sent it.
    const practice = events.find((e) => e.event === 'practice_start');
    expect(practice.properties.$current_url).toBe(`${ORIGIN}/?utm_source=share&utm_medium=pull`);
    expect(practice.properties.$referrer).toBe(`${ORIGIN}/duel`);
    expect(practice.properties.utm_source).toBe('share');
    expect(practice.properties.via).toBe('duel');
    const identify = events.find((e) => e.event === '$identify');
    expect(identify.$set_once.$initial_current_url).toBe(`${ORIGIN}/?utm_source=share&utm_medium=pull`);
    expect(identify.$set_once.$initial_referrer).toBe(`${ORIGIN}/duel`);
  });

  // posthog keeps the first address a device arrived on, in localStorage and
  // in a cookie that goes with every request to this site.
  it('keeps the account tokens of a confirmation landing out of what it stores on the device', async () => {
    const { analytics } = await boot();
    analytics.trackEvent('practice_start', { first: true, via: 'duel' });
    await settle();

    const stored = JSON.stringify({ ...localStorage }) + document.cookie;
    expect(stored).toContain('ph_phc_privacy_test_posthog');
    expect(TOKENS.filter((token) => stored.includes(token))).toEqual([]);
  });
});

// App tells analytics who the player is once auth has settled (and only
// then): the account's id, or null. PostHog's stored identity is shared by
// every tab, so it also knows about a sign-out in another one.
describe('who PostHog is told the player is', () => {
  const OTHER = '99999999-8888-7777-6666-555555555555';
  const identifies = (events) => events.filter((e) => e.event === '$identify');
  const userState = (posthog) => posthog.get_property('$user_state');

  it('keeps a guest one person from page load to page load', async () => {
    const first = await boot((analytics) => analytics.syncIdentity(null));
    const guest = first.posthog.get_distinct_id();
    const second = await boot((analytics) => analytics.syncIdentity(null));
    expect(second.posthog).not.toBe(first.posthog);
    expect(second.posthog.get_distinct_id()).toBe(guest);
    expect(identifies([...first.events, ...second.events])).toEqual([]);
  });

  it('identifies a signed-in player once, not on every page load', async () => {
    const first = await boot((analytics) => analytics.syncIdentity(UID));
    expect(identifies(first.events)).toHaveLength(1);
    const second = await boot((analytics) => analytics.syncIdentity(UID));
    expect(identifies(second.events)).toEqual([]);
    expect(second.posthog.get_distinct_id()).toBe(UID);
  });

  it('lets go of the account on a page load with no session (signed out in another tab)', async () => {
    await boot((analytics) => analytics.syncIdentity(UID));
    const after = await boot((analytics) => analytics.syncIdentity(null));
    expect(after.posthog.get_distinct_id()).not.toBe(UID);
    expect(userState(after.posthog)).toBe('anonymous');
  });

  it('lets go on a sign-out in this tab, and starts afresh for another account', async () => {
    const { analytics, posthog, events } = await boot((a) => a.syncIdentity(UID));
    analytics.syncIdentity(null);
    expect(posthog.get_distinct_id()).not.toBe(UID);
    expect(userState(posthog)).toBe('anonymous');

    analytics.syncIdentity(UID);
    analytics.syncIdentity(OTHER);
    const last = identifies(events).at(-1);
    expect(last.properties.distinct_id).toBe(OTHER);
    expect(last.properties.$anon_distinct_id).not.toBe(UID);
    expect(posthog.get_distinct_id()).toBe(OTHER);
  });

  // App says who the player is only when auth settles or the account
  // changes. Said while analytics were refused, it was dropped, and a player
  // who then allowed them stayed anonymous for the rest of the page load.
  const sentAs = (events, name) => events.find((e) => e.event === name)?.properties.distinct_id;

  it('identifies a player who signed in while analytics were refused, once they are allowed', async () => {
    localStorage.setItem(CONSENT_KEY, consentRecord('denied', 0));
    const { analytics, events, start } = await boot((a) => a.syncIdentity(UID));
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    await start();
    analytics.trackEvent('practice_start', { first: true });
    expect(sentAs(events, 'practice_start')).toBe(UID);
    expect(identifies(events)).toHaveLength(1);
  });

  it('identifies them though a refusal dropped the queue that held the sign-in', async () => {
    localStorage.removeItem(CONSENT_KEY);
    const { analytics, events, start, dropQueued } = await boot((a) => a.syncIdentity(UID));
    // The banner's Refuse, then Settings' Allow.
    localStorage.setItem(CONSENT_KEY, consentRecord('denied', 0));
    dropQueued();
    analytics.reset();
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    await start();
    analytics.trackEvent('practice_start', { first: true });
    expect(sentAs(events, 'practice_start')).toBe(UID);
    expect(identifies(events)).toHaveLength(1);
  });

  // Allowed again after a refusal, whose reset let go of the account.
  it('identifies them again when analytics are allowed again', async () => {
    const { analytics, events, start } = await boot((a) => a.syncIdentity(UID));
    localStorage.setItem(CONSENT_KEY, consentRecord('denied', 0));
    analytics.reset();
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    await start();
    analytics.trackEvent('practice_start', { first: true });
    expect(sentAs(events, 'practice_start')).toBe(UID);
  });

  // Whatever was said while the SDK loaded, the latest word is who the player
  // is, and the events held meanwhile go as theirs. Replaying the older words
  // reset and re-identified in between.
  it('says who the player is once as it starts, from the latest word, before what was held goes', async () => {
    const { events } = await boot((a) => {
      a.syncIdentity(OTHER);
      a.trackEvent('practice_start', { first: true });
      a.syncIdentity(null);
      a.syncIdentity(UID);
    });
    expect(identifies(events)).toHaveLength(1);
    expect(identifies(events)[0].properties.distinct_id).toBe(UID);
    expect(sentAs(events, 'practice_start')).toBe(UID);
  });

  it('still runs a reset held in the queue, in its place', async () => {
    const { posthog, events } = await boot((a) => {
      a.syncIdentity(UID);
      a.trackEvent('practice_start', { first: true });
      a.reset();
      a.trackEvent('signup', { after_practice: true });
    });
    expect(identifies(events)).toHaveLength(1);
    expect(sentAs(events, 'practice_start')).toBe(UID);
    expect(sentAs(events, 'signup')).not.toBe(UID);
    expect(userState(posthog)).toBe('anonymous');
  });
});
