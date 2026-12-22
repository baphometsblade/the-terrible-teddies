// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://terribleteddies.test/"}
import { vi } from 'vitest';
import { CONSENT_KEY, consentRecord } from '@/lib/consent';

// What the real posthog-js leaves on the player's device, started the way the
// app starts it (src/utils/analytics.js). It keeps the first address a device
// arrived on and the one this session came in by, with their referrers, in
// localStorage, in a cookie that goes with every request to this site, and in
// sessionStorage. Nothing reaches the network. The page is served over https,
// as the live one is, or the SDK's secure cookie would not be kept.
const ORIGIN = 'https://terribleteddies.test';
const KEY = 'phc_storage_test';
const NAME = `ph_${KEY}_posthog`;
const UID = '11111111-2222-3333-4444-555555555555';
const SLIP = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ARRIVAL = `/?duel=ABC123&pub=PUBCODE1&replay=REPLAY99&slip=${SLIP}&friend=inv12345`
  + '&utm_source=share&utm_medium=pull&gclid=G1CLICK';
const REFERRER = `${ORIGIN}/duel/SECRET9`;
const SECRETS = ['ABC123', 'PUBCODE1', 'REPLAY99', SLIP, 'inv12345', 'G1CLICK', 'SECRET9'];
const secretsIn = (text) => SECRETS.filter((secret) => text.includes(secret));

// (Every name kept, too: the cookie's is in document.cookie.)
const everythingStored = () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
  + decodeURIComponent(document.cookie);
const inLocalStorage = () => JSON.parse(localStorage.getItem(NAME));
const inSessionStorage = () => JSON.parse(sessionStorage.getItem(NAME));
const inCookie = () => {
  const held = document.cookie.split('; ').find((cookie) => cookie.startsWith(`${NAME}=`));
  return held ? JSON.parse(decodeURIComponent(held.slice(NAME.length + 1))) : null;
};
const setCookie = (value) => {
  document.cookie = `${NAME}=${encodeURIComponent(JSON.stringify(value))}; path=/; Secure; SameSite=Lax`;
};
const arrive = (address, referrer = '') => {
  window.history.replaceState({}, '', address);
  Object.defineProperty(document, 'referrer', { value: referrer, configurable: true });
};
// The page is reloaded or left: the SDK writes down what it still held.
const leavePage = () => window.dispatchEvent(new Event('pagehide'));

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
  localStorage.clear();
  sessionStorage.clear();
  document.cookie = `${NAME}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
  vi.stubEnv('VITE_POSTHOG_KEY', KEY);
  // In a dev build analytics.js opts the SDK out of capturing (loaded()).
  vi.stubEnv('DEV', false);
});

afterEach(() => {
  leavePage();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.doUnmock('posthog-js');
  arrive('/');
});

// A page load: the app's analytics and the SDK as a fresh page has them.
// openPage stops short of starting the SDK.
const openPage = async () => {
  vi.resetModules();
  vi.doMock('posthog-js', async (importOriginal) => {
    const actual = await importOriginal();
    return { ...actual, default: new actual.PostHog() };
  });
  const mod = await import('@/utils/analytics');
  const { default: posthog } = await import('posthog-js');
  const events = [];
  posthog.on('eventCaptured', (event) => events.push(event));
  return { ...mod, analytics: mod.default, posthog, events };
};
const boot = async () => {
  const page = await openPage();
  await page.initializePostHog();
  return page;
};

describe('what PostHog keeps on the device', () => {
  it('never writes a code or a path id down, not even for a moment', async () => {
    const written = [];
    const { setItem } = Storage.prototype;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function keep(name, value) {
      written.push(value);
      return setItem.call(this, name, value);
    });
    const cookies = vi.spyOn(Document.prototype, 'cookie', 'set');
    // The clock the SDK reads, to let a session run out.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T20:00:00Z') });

    arrive(ARRIVAL, REFERRER);
    const { analytics, posthog } = await boot();
    const save = () => { leavePage(); return everythingStored(); };
    expect(secretsIn(save())).toEqual([]);

    // Each of these writes the address and the referrer down again.
    analytics.trackEvent('practice_start', { first: true });
    expect(secretsIn(save())).toEqual([]);
    analytics.syncIdentity(UID);
    expect(secretsIn(save())).toEqual([]);
    analytics.reset();
    analytics.trackEvent('after_a_reset');
    expect(secretsIn(save())).toEqual([]);
    const session = posthog.get_session_id();
    vi.setSystemTime(new Date('2026-12-22T21:00:00Z'));
    analytics.trackEvent('in_a_new_session');
    expect(posthog.get_session_id()).not.toBe(session);
    expect(secretsIn(save())).toEqual([]);

    const cookiesWritten = cookies.mock.calls.map(([cookie]) => decodeURIComponent(cookie));
    expect(written.some((value) => value.includes('$initial_person_info'))).toBe(true);
    expect(cookiesWritten.some((value) => value.includes('$initial_person_info'))).toBe(true);
    expect(secretsIn([...written, ...cookiesWritten].join())).toEqual([]);
  });

  it('keeps the page, its campaign and the kind of page that sent it', async () => {
    arrive(ARRIVAL, REFERRER);
    const { analytics } = await boot();
    analytics.trackEvent('practice_start');
    leavePage();

    const first = { r: `${ORIGIN}/duel`, u: `${ORIGIN}/?utm_source=share&utm_medium=pull` };
    expect(inLocalStorage().$initial_person_info).toEqual(first);
    expect(inLocalStorage().$client_session_props.props).toEqual(first);
    expect(inCookie().$initial_person_info).toEqual(first);
    expect(inSessionStorage()).toMatchObject({
      utm_source: 'share',
      utm_medium: 'pull',
      $referrer: `${ORIGIN}/duel`,
      $referring_domain: 'terribleteddies.test',
    });
  });

  it('keeps only the site of another page that sent the player, and none of the search', async () => {
    arrive('/', 'https://www.google.com/search?q=SECRET9+teddies');
    const { analytics, events } = await boot();
    analytics.trackEvent('practice_start');
    analytics.trackEvent('practice_end');
    leavePage();
    expect(secretsIn(everythingStored())).toEqual([]);
    expect(inLocalStorage().$initial_person_info).toEqual({ r: 'https://www.google.com', u: `${ORIGIN}/` });
    expect(inSessionStorage()).toMatchObject({ $referrer: 'https://www.google.com', $search_engine: 'google' });
    expect(events.at(-1).properties.$search_engine).toBe('google');
  });
});

describe('a device an earlier version left the whole address on', () => {
  const RAW = { r: REFERRER, u: `${ORIGIN}${ARRIVAL}` };
  const GUEST = '01a29b4e-8744-7581-b09c-922ab208e64a';
  const now = Date.now();
  const seed = (more = {}) => {
    const kept = {
      distinct_id: GUEST,
      $device_id: GUEST,
      $user_state: 'anonymous',
      $sesid: [now, '01a29b4e-8755-7cf5-927e-2b5c30c63b83', now],
      $initial_person_info: RAW,
    };
    localStorage.setItem(NAME, JSON.stringify({
      ...kept,
      $client_session_props: { sessionId: '01a29b4e-8755-7cf5-927e-2b5c30c63b83', props: RAW },
      ...more,
    }));
    setCookie(kept);
    sessionStorage.setItem(NAME, JSON.stringify({
      utm_source: 'share', utm_medium: 'pull', gclid: 'G1CLICK', $referrer: REFERRER, $referring_domain: 'terribleteddies.test',
    }));
    expect(secretsIn(everythingStored())).toEqual(SECRETS);
    expect(secretsIn(decodeURIComponent(document.cookie))).toEqual(SECRETS);
  };

  it('is cleaned as the SDK starts, before anything is counted, and stays the same person', async () => {
    seed();
    const { posthog } = await boot();
    // At once, and the guest is never off the device meanwhile: a second tab
    // that opened to find nobody there would call them a new person.
    expect(secretsIn(everythingStored())).toEqual([]);
    expect(inLocalStorage().distinct_id).toBe(GUEST);
    expect(inCookie().distinct_id).toBe(GUEST);

    const first = { r: `${ORIGIN}/duel`, u: `${ORIGIN}/?utm_source=share&utm_medium=pull` };
    expect(inLocalStorage().$initial_person_info).toEqual(first);
    expect(inLocalStorage().$client_session_props.props).toEqual(first);
    expect(inCookie().$initial_person_info).toEqual(first);
    expect(posthog.get_distinct_id()).toBe(GUEST);
    leavePage();
    expect(secretsIn(everythingStored())).toEqual([]);
    expect(inSessionStorage()).toMatchObject({ utm_source: 'share', $referrer: `${ORIGIN}/duel` });
  });

  // What an event changes is saved a moment after it, and nobody has to leave
  // the page for that.
  it('saves what an event changed by itself, still clean', async () => {
    seed();
    const { analytics } = await boot();
    analytics.syncIdentity(UID);
    expect(inLocalStorage().distinct_id).toBe(GUEST);
    await vi.waitFor(() => expect(inLocalStorage().distinct_id).toBe(UID), { timeout: 2000 });
    expect(inCookie().distinct_id).toBe(UID);
    expect(secretsIn(everythingStored())).toEqual([]);
  });

  it('is still credited to the share it came in by when the player signs in', async () => {
    seed();
    const { analytics, posthog, events } = await boot();
    analytics.syncIdentity(UID);
    const identify = events.find((e) => e.event === '$identify');
    expect(identify.properties.$anon_distinct_id).toBe(GUEST);
    expect(identify.$set_once).toMatchObject({
      $initial_utm_source: 'share',
      $initial_utm_medium: 'pull',
      $initial_referrer: `${ORIGIN}/duel`,
      $initial_current_url: `${ORIGIN}/?utm_source=share&utm_medium=pull`,
    });
    expect(identify.properties).toMatchObject({
      $session_entry_url: `${ORIGIN}/?utm_source=share&utm_medium=pull`,
      $session_entry_utm_source: 'share',
      $session_entry_pathname: '/',
    });
    expect(posthog.get_distinct_id()).toBe(UID);
    analytics.syncIdentity(null);
    expect(posthog.get_distinct_id()).not.toBe(UID);
    expect(posthog.get_property('$user_state')).toBe('anonymous');
  });

  // The names older versions of the SDK used, which this one still reads.
  it('is cleaned of the older names too', async () => {
    localStorage.setItem(NAME, JSON.stringify({
      distinct_id: GUEST,
      $device_id: GUEST,
      $initial_referrer_info: { $referrer: REFERRER, $referring_domain: 'terribleteddies.test' },
      $initial_campaign_params: { utm_source: 'share', gclid: 'G1CLICK' },
      $client_session_props: {
        sessionId: 's1',
        props: { initialPathName: '/duel/SECRET9', referringDomain: 'terribleteddies.test', utm_source: 'share' },
      },
    }));
    await boot();
    leavePage();
    expect(inLocalStorage()).toMatchObject({
      $initial_referrer_info: { $referrer: `${ORIGIN}/duel`, $referring_domain: 'terribleteddies.test' },
      $initial_campaign_params: { utm_source: 'share' },
      $client_session_props: { props: { initialPathName: '/duel', utm_source: 'share' } },
    });
    expect(secretsIn(everythingStored())).toEqual([]);
  });
});

// What Refuse does (ConsentNotice, and Settings' AccountData).
describe('a refusal', () => {
  const refuse = ({ dropQueuedAnalytics, analytics }) => {
    localStorage.setItem(CONSENT_KEY, consentRecord('denied', 0));
    dropQueuedAnalytics();
    analytics.reset();
  };

  // A started SDK clears its own record. One whose start is still waiting is
  // never fetched, and the last visit's record would stay for good.
  it('takes an earlier visit\'s record off the device when the SDK has yet to start', async () => {
    arrive(ARRIVAL, REFERRER);
    const last = await boot();
    last.analytics.syncIdentity(UID);
    leavePage();
    expect(everythingStored()).toContain(UID);

    const page = await openPage();
    page.startPostHogAfterBoot();
    refuse(page);
    expect(everythingStored()).not.toContain(NAME);
    expect(everythingStored()).not.toContain(UID);
  });

  it('is kept when it lands while the SDK is still on its way', async () => {
    const page = await openPage();
    const starting = page.initializePostHog();
    page.trackEvent('practice_start');
    refuse(page);
    await starting;
    leavePage();
    expect(everythingStored()).not.toContain(NAME);
    expect(page.events).toEqual([]);

    // Taken back, the SDK starts as it would have.
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    await page.initializePostHog();
    page.trackEvent('practice_end');
    expect(page.events.map((e) => e.event)).toEqual(['practice_end']);
  });
});

it('still counts, and throws nothing, where the browser will not store', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
  arrive(ARRIVAL, REFERRER);
  const { analytics, events } = await boot();
  expect(() => analytics.trackEvent('practice_start')).not.toThrow();
  expect(events.map((e) => e.event)).toEqual(['practice_start']);
  leavePage();
  expect(secretsIn(decodeURIComponent(document.cookie))).toEqual([]);
});
