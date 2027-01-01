import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONSENT_KEY, consentRecord, hasAnalyticsConsent, parseConsent, writeConsent } from './consent';
import { LANDING, PUBLIC_DESCRIPTION, PUBLIC_OG_DESCRIPTION, PUBLIC_SITE_ORIGIN, PUBLIC_TITLE } from './publicCopy';
import { structuredData } from './structuredData';
import { isAdminPath, showPublicLanding } from './publicPaths';
import { RECOVERY_RESUME_KEY } from './authLanding';
import { DOOR_KEY, doorRecord } from './door';
import { backoffMs, isRetryableError, withRetry } from './retry';
import {
  SHARE_OUTCOMES, SHARE_SURFACES, dropPendingProduct, eventsFromScreen, eventsFromStoreChange, flushFunnelMarks, productAnalyticsEnabled, sanitizeProps, trackProduct,
} from './productEvents';
import { dropFunnelMarks, markDoorPass, markLandingEnter } from './funnelMarks';
import { ARRIVALS } from './arrival';
import { PATREON_SURFACES, PATREON_URL, patreonHref } from './patreon';
import { flagEnabled, featureFlagRequest, loadFeatureFlags, parseFlagRows, resetFlagsForTests } from './featureFlags';
import { outageActive, resetHealthForTests } from './supabaseHealth';
import { accountActionMessage, clearLocalAccount, isExportPayload } from './accountData';
import { readSentryDsn } from './sentry';
import { scrubSentryEvent } from './sentryScrub';
import { overBudget, WEB_VITALS_BUDGET } from './webVitals';
import analytics from '@/utils/analytics';

vi.mock('@/utils/analytics', () => ({
  default: { trackEvent: vi.fn(), trackShopView: vi.fn() },
}));

const mem = (seed = {}) => {
  const data = new Map(Object.entries(seed));
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    clear: () => data.clear(),
    dump: () => data,
  };
};

describe('consent', () => {
  it('treats anything it cannot read as not a yes', () => {
    expect(parseConsent(null)).toBe('unknown');
    expect(parseConsent('nope')).toBe('unknown');
    expect(parseConsent(JSON.stringify({ v: 2, analytics: true, at: 1 }))).toBe('unknown');
    expect(parseConsent(consentRecord('granted', 5))).toBe('granted');
    expect(parseConsent(consentRecord('denied', 5))).toBe('denied');
  });

  it('round-trips a choice and refuses a typo', () => {
    const storage = mem();
    expect(writeConsent('granted', 10, storage)).toBe(true);
    expect(hasAnalyticsConsent(storage)).toBe(true);
    expect(() => consentRecord('maybe', 1)).toThrow(RangeError);
  });
});

describe('public paths', () => {
  const ask = mem();
  const passed = mem({ [DOOR_KEY]: doorRecord('pass', 1) });

  it('shows the landing only before an answer, and not for a shortcut or a reset link', () => {
    expect(showPublicLanding({ href: 'https://terribleteddies.vercel.app/', storage: ask })).toBe(true);
    expect(showPublicLanding({ href: 'https://terribleteddies.vercel.app/', storage: passed })).toBe(false);
    expect(showPublicLanding({ href: 'https://terribleteddies.vercel.app/?action=battle', storage: ask })).toBe(false);
    expect(showPublicLanding({
      href: 'https://terribleteddies.vercel.app/#access_token=t&type=recovery',
      storage: ask,
    })).toBe(false);
    const session = mem({ [RECOVERY_RESUME_KEY]: JSON.stringify({ at: Date.now(), uid: null }) });
    expect(showPublicLanding({
      href: 'https://terribleteddies.vercel.app/',
      storage: ask,
      session,
    })).toBe(false);
  });

  it('knows the staff desk, with or without a trailing slash', () => {
    expect(isAdminPath('/admin')).toBe(true);
    expect(isAdminPath('/admin/')).toBe(true);
    expect(isAdminPath('/')).toBe(false);
  });
});

describe('retry', () => {
  it('waits longer each time, and stops at four seconds plus jitter', () => {
    expect(backoffMs(0, () => 0)).toBe(300);
    expect(backoffMs(1, () => 0)).toBe(600);
    expect(backoffMs(8, () => 0)).toBe(4000);
  });

  it('retries a dead network and does not retry a refusal', async () => {
    expect(isRetryableError({ message: 'Failed to fetch', status: 0 })).toBe(true);
    expect(isRetryableError({ code: 'PT403', status: 403 })).toBe(false);
    const fn = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch', status: 0 } })
      .mockResolvedValueOnce({ data: { ok: true }, error: null });
    const result = await withRetry(fn, { sleep: () => Promise.resolve(), random: () => 0 });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(result.data).toEqual({ ok: true });
  });
});

describe('product events', () => {
  beforeEach(() => {
    analytics.trackEvent.mockClear();
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    vi.stubEnv('VITE_PRODUCT_ANALYTICS', '1');
  });

  it('is a no-op when the switch is off or consent is missing', () => {
    expect(productAnalyticsEnabled({ VITE_PRODUCT_ANALYTICS: '' }, mem({ [CONSENT_KEY]: consentRecord('granted', 0) }))).toBe(false);
    expect(productAnalyticsEnabled({ VITE_PRODUCT_ANALYTICS: 'off' }, mem({ [CONSENT_KEY]: consentRecord('granted', 0) }))).toBe(false);
    expect(productAnalyticsEnabled({ VITE_PRODUCT_ANALYTICS: '1' }, mem())).toBe(false);
  });

  it('sends only the allowlist, and a funnel step beside each of the four', () => {
    trackProduct('shop_view', { tab: 'gems', email: 'a@b.c', userId: 'u' });
    expect(analytics.trackEvent).toHaveBeenCalledWith('shop_view', { tab: 'gems' });
    expect(analytics.trackEvent).toHaveBeenCalledWith('funnel', { step: 'shop_view', step_index: 1 });
    expect(sanitizeProps({ tier: 'premium', won: false, difficulty: 'hard', tab: 'Gems', metric: 'LCP' }).tab).toBeUndefined();
  });

  it('counts the upgrades with their flags and nothing else', () => {
    analytics.trackEvent.mockClear();
    trackProduct('practice_start', { first: true, email: 'a@b.c' });
    trackProduct('signup', { after_practice: false, email: 'a@b.c', password: 'x' });
    trackProduct('signup_start', { after_practice: true, email: 'a@b.c' });
    trackProduct('landing_enter', { email: 'a@b.c' });
    trackProduct('door_pass');
    trackProduct('email_confirm', { token: 'secret' });
    trackProduct('day2_return', { day: '2027-01-02' });
    trackProduct('result_shown', { nudged: true, practice: false });
    trackProduct('play_again', { nudged: true, practice: false, line: 'free text' });
    trackProduct('streak_payout', { value: 2 });
    expect(analytics.trackEvent.mock.calls).toEqual([
      ['practice_start', { first: true }],
      ['signup', { after_practice: false }],
      ['signup_start', { after_practice: true }],
      ['landing_enter', {}],
      ['door_pass', {}],
      ['email_confirm', {}],
      ['day2_return', {}],
      ['result_shown', { nudged: true, practice: false }],
      ['play_again', { nudged: true, practice: false }],
      ['streak_payout', { value: 2 }],
    ]);
    expect(sanitizeProps({ first: 'yes', nudged: 1, practice: null })).toEqual({});
  });

  it('reads a nightly streak payout from its one write, and not from a save taken whole', () => {
    const prev = { totalBattles: 4, totalWins: 3, cardPacks: 0, premiumPacks: 0, legendaryPacks: 0, dailyStreak: 2 };
    expect(eventsFromStoreChange(prev, { ...prev, dailyStreak: 3, cardPacks: 1 })).toEqual([
      { name: 'streak_payout', props: { value: 1 } },
    ]);
    expect(eventsFromStoreChange({ ...prev, dailyStreak: 6 }, { ...prev, dailyStreak: 7, cardPacks: 2 })).toEqual([
      { name: 'streak_payout', props: { value: 2 } },
    ]);
    // A night that pays nothing, a jump of several nights, a pack count that
    // is not the night's, and a battle in the same write: none is a payout.
    expect(eventsFromStoreChange(prev, { ...prev, dailyStreak: 3 }).map((e) => e.name)).not.toContain('streak_payout');
    expect(eventsFromStoreChange(prev, { ...prev, dailyStreak: 7, cardPacks: 2 }).map((e) => e.name)).not.toContain('streak_payout');
    expect(eventsFromStoreChange(prev, { ...prev, dailyStreak: 3, cardPacks: 5 }).map((e) => e.name)).not.toContain('streak_payout');
    expect(eventsFromStoreChange(prev, { ...prev, totalBattles: 5, dailyStreak: 3, cardPacks: 1 }).map((e) => e.name)).not.toContain('streak_payout');
  });

  it('counts a share as its surface and outcome, and an arrival as one of the named links', () => {
    analytics.trackEvent.mockClear();
    trackProduct('share', { surface: 'pull', outcome: 'shared', text: 'A pack opened', url: 'https://x' });
    trackProduct('share', { surface: 'replay', outcome: 'copied', code: 'abc12345' });
    trackProduct('practice_start', { first: true, via: 'pull' });
    trackProduct('signup', { after_practice: true, via: 'replay' });
    trackProduct('practice_start', { first: false, via: null });
    expect(analytics.trackEvent.mock.calls).toEqual([
      ['share', { surface: 'pull', outcome: 'shared' }],
      ['share', { surface: 'replay', outcome: 'copied' }],
      ['practice_start', { first: true, via: 'pull' }],
      ['signup', { after_practice: true, via: 'replay' }],
      ['practice_start', { first: false }],
    ]);
    for (const outcome of SHARE_OUTCOMES) expect(sanitizeProps({ outcome })).toEqual({ outcome });
    for (const surface of SHARE_SURFACES) expect(sanitizeProps({ surface })).toEqual({ surface });
    for (const via of ARRIVALS) expect(sanitizeProps({ via })).toEqual({ via });
    // Anything else is dropped: a free-text place, a URL, a code, a case change.
    for (const bad of ['Pull', 'pull ', 'https://terribleteddies.vercel.app/?replay=abc', 'abc12345', 42, true]) {
      expect(sanitizeProps({ surface: bad, outcome: bad, via: bad })).toEqual({});
    }
  });

  it('counts a Patreon open as the screen it came from, and nothing else, with no funnel step', () => {
    analytics.trackEvent.mockClear();
    trackProduct('patreon_open', { surface: 'shop', href: patreonHref('shop'), email: 'a@b.c' });
    trackProduct('patreon_open', { surface: 'settings', url: PATREON_URL, tier: 'gold' });
    trackProduct('patreon_open', { surface: 'menu' });
    expect(analytics.trackEvent.mock.calls).toEqual([
      ['patreon_open', { surface: 'shop' }],
      ['patreon_open', { surface: 'settings' }],
      ['patreon_open', {}],
    ]);
    for (const surface of PATREON_SURFACES) expect(sanitizeProps({ surface })).toEqual({ surface });
    // A surface nobody named is dropped, as the share surfaces' are.
    for (const bad of ['Shop', 'settings ', 'patreon', 'menu', PATREON_URL, patreonHref('shop'), 42, null]) {
      expect(sanitizeProps({ surface: bad }), String(bad)).toEqual({});
    }
    // The share surfaces are untouched by the two new ones.
    for (const surface of SHARE_SURFACES) expect(sanitizeProps({ surface })).toEqual({ surface });
  });

  it('counts a gem pick as its bundle id or none, and nothing else, with no funnel step', () => {
    analytics.trackEvent.mockClear();
    trackProduct('gem_interest', { bundle: 'gems_large', price: 9.99, email: 'a@b.c' });
    expect(analytics.trackEvent).toHaveBeenCalledTimes(1);
    expect(analytics.trackEvent).toHaveBeenCalledWith('gem_interest', { bundle: 'gems_large' });
    expect(sanitizeProps({ bundle: 'none' })).toEqual({ bundle: 'none' });
    for (const bundle of ['GEMS_LARGE', 'gems_large; drop', 'a@b.c', 'gems_', 42]) {
      expect(sanitizeProps({ bundle })).toEqual({});
    }
  });

  // The closed till's poll counts a pick only once PostHog has it, so the
  // pick's onSent rides with it to analytics.trackEvent. A funnel step sent
  // beside an event never carries it, and an event not sent takes none.
  it('hands an onSent to analytics with the named event alone', () => {
    analytics.trackEvent.mockClear();
    const onSent = vi.fn();
    expect(trackProduct('shop_view', { tab: 'gems' }, onSent)).toBe(true);
    expect(trackProduct('gem_interest', { bundle: 'none' }, onSent)).toBe(true);
    expect(trackProduct('gem_pick', { bundle: 'none' }, onSent)).toBe(false);
    expect(analytics.trackEvent.mock.calls).toEqual([
      ['shop_view', { tab: 'gems' }, onSent],
      ['funnel', { step: 'shop_view', step_index: 1 }],
      ['gem_interest', { bundle: 'none' }, onSent],
    ]);
  });

  it('reads a match end and a single pack from a store change, and a match start from the screen', () => {
    const prev = { totalBattles: 1, totalWins: 1, cardPacks: 2, premiumPacks: 0, legendaryPacks: 0, difficulty: 'normal' };
    expect(eventsFromStoreChange(prev, { ...prev, totalBattles: 2, totalWins: 1 })).toEqual([
      { name: 'match_end', props: { won: false, difficulty: 'normal' } },
    ]);
    expect(eventsFromStoreChange(prev, { ...prev, cardPacks: 1 })).toEqual([
      { name: 'pack_open', props: { tier: 'regular' } },
    ]);
    expect(eventsFromScreen('menu', 'battle', 'hard')).toEqual([
      { name: 'match_start', props: { difficulty: 'hard' } },
    ]);
    expect(eventsFromScreen('menu', 'battle', 'easy', 0)).toEqual([
      { name: 'match_start', props: { difficulty: 'easy', first: true } },
    ]);
    expect(eventsFromStoreChange(
      { totalBattles: 0, totalWins: 0, cardPacks: 1, premiumPacks: 0, legendaryPacks: 0, difficulty: 'easy', packOpens: 0 },
      { totalBattles: 1, totalWins: 1, cardPacks: 1, premiumPacks: 0, legendaryPacks: 0, difficulty: 'easy', packOpens: 0 },
    )).toEqual([
      { name: 'match_end', props: { won: true, difficulty: 'easy', first: true } },
    ]);
    expect(eventsFromStoreChange(
      { totalBattles: 1, totalWins: 1, cardPacks: 2, premiumPacks: 0, legendaryPacks: 0, packOpens: 0 },
      { totalBattles: 1, totalWins: 1, cardPacks: 1, premiumPacks: 0, legendaryPacks: 0, packOpens: 0 },
    )).toEqual([
      { name: 'pack_open', props: { tier: 'regular', first: true } },
    ]);
    expect(eventsFromScreen('battle', 'battle', 'hard')).toEqual([]);
  });

  // It runs inside the Shop's effect and the store's subscriber: a throw
  // there crashes the dialog or the action that wrote, so a failed count is
  // dropped instead.
  it('sends landing and door marks only after consent, and drops personal data', () => {
    localStorage.removeItem('terrible-teddies-funnel-landing');
    localStorage.removeItem('terrible-teddies-funnel-door');
    localStorage.removeItem('terrible-teddies-funnel-pending');
    markLandingEnter();
    markDoorPass();
    analytics.trackEvent.mockClear();
    localStorage.setItem(CONSENT_KEY, consentRecord('denied', 0));
    expect(flushFunnelMarks()).toBe(false);
    expect(analytics.trackEvent).not.toHaveBeenCalled();
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    expect(flushFunnelMarks()).toBe(true);
    const names = analytics.trackEvent.mock.calls.map(([name]) => name);
    expect(names.filter((name) => name === 'landing_enter')).toHaveLength(1);
    expect(names.filter((name) => name === 'door_pass')).toHaveLength(1);
  });

  it('holds a product event while consent is unknown and sends it after Allow', () => {
    localStorage.removeItem('terrible-teddies-funnel-pending');
    localStorage.removeItem(CONSENT_KEY);
    analytics.trackEvent.mockClear();
    expect(trackProduct('signup_start', { after_practice: true, email: 'a@b.c' })).toBe(false);
    expect(analytics.trackEvent).not.toHaveBeenCalled();
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    expect(flushFunnelMarks()).toBe(true);
    expect(analytics.trackEvent.mock.calls.map(([name]) => name)).toContain('signup_start');
    expect(JSON.stringify(analytics.trackEvent.mock.calls)).not.toMatch(/a@b\.c/);
    expect(JSON.stringify(analytics.trackEvent.mock.calls)).not.toMatch(/@|password|token/i);
  });

  it('does not hold a gem pick that needs its sent callback', () => {
    localStorage.removeItem('terrible-teddies-funnel-pending');
    localStorage.removeItem(CONSENT_KEY);
    const onSent = vi.fn();
    expect(trackProduct('gem_interest', { bundle: 'none' }, onSent)).toBe(false);
    expect(onSent).not.toHaveBeenCalled();
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    flushFunnelMarks();
    expect(analytics.trackEvent.mock.calls.map(([name]) => name)).not.toContain('gem_interest');
  });

  it('keeps the first held events when the queue is full', () => {
    localStorage.removeItem('terrible-teddies-funnel-pending');
    localStorage.removeItem(CONSENT_KEY);
    analytics.trackEvent.mockClear();
    expect(trackProduct('practice_start', { first: true })).toBe(false);
    for (let i = 0; i < 24; i += 1) trackProduct('match_start', { difficulty: 'easy' });
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    expect(flushFunnelMarks()).toBe(true);
    const names = analytics.trackEvent.mock.calls.map(([name]) => name);
    expect(names[0]).toBe('practice_start');
    expect(names.filter((name) => name === 'match_start')).toHaveLength(19);
  });

  it('sends a day-two return that was noted before a later Allow', () => {
    localStorage.clear();
    localStorage.setItem('terrible-teddies-first-visit', '2027-01-01');
    localStorage.setItem('terrible-teddies-day2-pending', '1');
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    analytics.trackEvent.mockClear();
    expect(flushFunnelMarks()).toBe(true);
    expect(analytics.trackEvent.mock.calls.map(([name]) => name).filter((name) => name === 'day2_return')).toHaveLength(1);
  });

  it('drops held funnel marks when the cookie choice is a no', () => {
    markLandingEnter();
    markDoorPass();
    trackProduct('signup_start');
    dropPendingProduct();
    dropFunnelMarks();
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    analytics.trackEvent.mockClear();
    expect(flushFunnelMarks()).toBe(true);
    const names = analytics.trackEvent.mock.calls.map(([name]) => name);
    expect(names).not.toContain('landing_enter');
    expect(names).not.toContain('door_pass');
    expect(names).not.toContain('signup_start');
  });

  it('never throws, whatever the analytics pipe does', () => {
    analytics.trackEvent.mockImplementationOnce(() => { throw new TypeError('not a function'); });
    expect(() => trackProduct('shop_view', { tab: 'gems' })).not.toThrow();
  });
});

describe('feature flags', () => {
  beforeEach(() => {
    resetFlagsForTests();
    localStorage.clear();
  });

  it('keeps well-formed booleans and drops the rest', () => {
    expect(parseFlagRows([
      { key: 'public_landing', enabled: false },
      { key: 'Bad', enabled: true },
      { key: 'consent_banner', enabled: 'yes' },
    ])).toEqual({ public_landing: false });
  });

  it('reads them through the retry helper and remembers a miss as the fallback', async () => {
    const client = {
      from: () => ({
        select: () => Promise.resolve({
          data: [{ key: 'public_landing', enabled: false }],
          error: null,
        }),
      }),
    };
    await loadFeatureFlags(client);
    expect(flagEnabled('public_landing', true)).toBe(false);
    expect(flagEnabled('missing', true)).toBe(true);
  });

  it('builds a REST read that does not import the Supabase client', () => {
    const req = featureFlagRequest('https://example.supabase.co/', 'anon-key');
    expect(req.href).toBe('https://example.supabase.co/rest/v1/feature_flags?select=key%2Cenabled');
    expect(req.headers.apikey).toBe('anon-key');
    expect(req.headers.Authorization).toBe('Bearer anon-key');
    expect(featureFlagRequest('not a url', 'k')).toBeNull();
    expect(featureFlagRequest('https://example.supabase.co', '')).toBeNull();
    const source = readFileSync(resolve(process.cwd(), 'src/lib/featureFlags.js'), 'utf8');
    expect(source).not.toMatch(/supabaseClient/);
  });

  it('takes plain http from this machine only', () => {
    for (const url of ['http://localhost:54321', 'http://127.0.0.1:54321/', 'http://localhost']) {
      expect(featureFlagRequest(url, 'k')?.href, url).toBe(`${url.replace(/\/$/, '')}/rest/v1/feature_flags?select=key%2Cenabled`);
    }
    for (const url of ['http://example.supabase.co', 'http://localhost.example.com', 'http://localhost:1@example.com', 'http://127.0.0.1.example.com', 'ftp://localhost']) {
      expect(featureFlagRequest(url, 'k'), url).toBeNull();
    }
  });

  // A build with no address has nobody to ask. It was counted as two failures
  // to answer, and the game told the player that the club's books were down.
  it('does not call a build with no server an outage', async () => {
    resetHealthForTests();
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
    const asked = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    localStorage.setItem('terrible-teddies-flags', JSON.stringify({ public_landing: false }));
    try {
      expect(await loadFeatureFlags()).toEqual({ public_landing: false });
      expect(asked).not.toHaveBeenCalled();
      expect(outageActive()).toBe(false);
    } finally {
      asked.mockRestore();
      vi.unstubAllEnvs();
      resetHealthForTests();
    }
  });
});

describe('account data', () => {
  it('speaks a rate limit and a dead network in the house voice', () => {
    // This used to be "Give it a minute", said to downloads (3 an hour) and
    // deletions (2 a day) as well as to the staff counts (30 a minute). With no
    // action named it now says only what is true of all of them; accountData.test.js
    // holds each limit's own line to the SQL.
    expect(accountActionMessage({ code: 'PT429', message: 'slow down' }, 'nope')).toMatch(/wait a while/i);
    expect(accountActionMessage({ message: 'Failed to fetch' }, 'nope')).toMatch(/Nothing was changed/);
  });

  it('clears the device and keeps the door', () => {
    const local = mem({
      [DOOR_KEY]: doorRecord('pass', 1),
      'terrible-teddies-storage': '{}',
      'sb-test-auth-token': 'tok',
    });
    const session = mem({ reset: '1' });
    clearLocalAccount(local, session);
    expect(local.dump().get(DOOR_KEY)).toBe(doorRecord('pass', 1));
    expect(local.dump().has('terrible-teddies-storage')).toBe(false);
    expect(session.dump().size).toBe(0);
    expect(isExportPayload({ exported_at: '2026-11-07T00:00:00Z' })).toBe(true);
    expect(isExportPayload({ email: 'a@b.c' })).toBe(false);
  });
});

describe('sentry and vitals', () => {
  it('accepts only a real DSN and strips identity from an event', () => {
    expect(readSentryDsn({ VITE_SENTRY_DSN: '' })).toBe('');
    expect(readSentryDsn({ VITE_SENTRY_DSN: 'not-a-dsn' })).toBe('');
    expect(readSentryDsn({ VITE_SENTRY_DSN: 'https://abc123@o1.ingest.sentry.io/12' })).toBe('https://abc123@o1.ingest.sentry.io/12');
    const clean = scrubSentryEvent({
      user: { email: 'a@b.c' },
      request: { url: 'https://terribleteddies.vercel.app/admin?token=1', cookies: 'a', headers: { a: 1 } },
      breadcrumbs: [{ data: { url: 'https://x.test/path?q=1', email: 'a@b.c' } }],
    });
    expect(clean.user).toBeUndefined();
    expect(clean.request.cookies).toBeUndefined();
    expect(clean.request.url).toBe('https://terribleteddies.vercel.app/admin');
    expect(clean.breadcrumbs[0].data.email).toBeUndefined();
    expect(clean.breadcrumbs[0].data.url).toBe('https://x.test/path');
  });

  it('flags a metric that misses its budget', () => {
    expect(overBudget('LCP', WEB_VITALS_BUDGET.LCP + 1)).toBe(true);
    expect(overBudget('CLS', WEB_VITALS_BUDGET.CLS)).toBe(false);
  });
});

describe('the public document', () => {
  const root = resolve(process.cwd());
  const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

  it('uses the public origin in the sitemap, the robots file and the structured data', () => {
    const html = read('index.html');
    expect(html).toContain(PUBLIC_TITLE);
    expect(html).toContain(PUBLIC_DESCRIPTION);
    expect(html).toContain(PUBLIC_OG_DESCRIPTION);
    expect(html).toContain(LANDING.lede);
    expect(html).toContain(LANDING.body);
    const script = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    expect(JSON.parse(script[1])).toEqual(structuredData());
    expect(read('public/sitemap.xml')).toContain(`${PUBLIC_SITE_ORIGIN}/`);
    expect(read('public/sitemap.xml')).toContain(`${PUBLIC_SITE_ORIGIN}/terms`);
    expect(read('public/sitemap.xml')).toContain(`${PUBLIC_SITE_ORIGIN}/privacy`);
    expect(read('public/sitemap.xml')).not.toContain('/admin');
    expect(read('public/robots.txt')).toContain(`Sitemap: ${PUBLIC_SITE_ORIGIN}/sitemap.xml`);
    expect(read('public/robots.txt')).toMatch(/Disallow:\s*\/admin/);
  });

  it('hides source maps and budgets the same LCP and CLS that Lighthouse asserts', () => {
    const vite = read('vite.config.js');
    expect(vite).toMatch(/sourcemap:\s*"hidden"/);
    expect(vite).toContain('hide-source-maps');
    const lh = JSON.parse(read('lighthouserc.json'));
    const assertions = lh.ci.assert.assertions;
    expect(assertions['largest-contentful-paint'][1].maxNumericValue).toBe(WEB_VITALS_BUDGET.LCP);
    expect(assertions['cumulative-layout-shift'][1].maxNumericValue).toBe(WEB_VITALS_BUDGET.CLS);
    const bootstrap = read('supabase/bootstrap.sql');
    for (const name of ['feature_flags', 'admin_growth_stats', 'export_my_data', 'delete_my_account', 'log_played_match']) {
      expect(bootstrap).toContain(name);
    }
  });
});
