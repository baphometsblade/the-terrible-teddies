import { describe, it, expect, vi, afterEach } from 'vitest';
import { getDefaultIntegrations } from '@sentry/react';
import {
  sentryEnabled, sentryRelease, sentryEnvironment, SENTRY_TEST_PARAM,
  SENTRY_TRACES_SAMPLE_RATE, SENTRY_SESSION_INTEGRATION,
} from './sentry';
import { CONSENT_KEY, consentRecord } from './consent';
import { redactText, scrubSentryEvent, scrubSentrySpan, scrubSentryMetric, scrubCrumb } from './sentryScrub';

const DSN = 'https://abc123@o1.ingest.us.sentry.io/12';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

describe('sentry redaction', () => {
  it('replaces JWTs, bearer tokens, secret pairs and emails in free text', () => {
    expect(redactText(`token ${JWT} failed`)).toBe('token [jwt] failed');
    expect(redactText('Authorization: Bearer abcdefghijklmnop')).not.toContain('abcdefghijklmnop');
    expect(redactText('sent Bearer abcdefghijklmnop')).toBe('sent Bearer [redacted]');
    expect(redactText('POST /token?refresh_token=r3fr3shv4lue&x=1')).toBe('POST /token?refresh_token=[redacted]&x=1');
    expect(redactText('{"apikey":"sb_publishable_123","ok":1}')).toBe('{"apikey":"[redacted]","ok":1}');
    expect(redactText('no account for mark.w+tt@example.co.uk')).toBe('no account for [email]');
    expect(redactText('sb_publishable_abcdefghijklmnopqrstuvwxyz')).toBe('[supabase-key]');
    expect(redactText('used sb_secret_abcdefghijklmnopqrstuvwxyz today')).toBe('used [supabase-key] today');
    expect(redactText('Cannot read properties of undefined')).toBe('Cannot read properties of undefined');
  });

  it('scrubs a Supabase key out of an exception and a breadcrumb', () => {
    const out = scrubSentryEvent({
      exception: { values: [{ type: 'Error', value: 'header sb_publishable_abcdefghijklmnopqrstuvwxyz' }] },
      breadcrumbs: [{ category: 'console', message: 'sb_secret_abcdefghijklmnopqrstuvwxyz' }],
    });
    expect(out.exception.values[0].value).toBe('header [supabase-key]');
    expect(out.breadcrumbs[0].message).toBe('[supabase-key]');
    expect(JSON.stringify(out)).not.toContain('sb_publishable_');
    expect(JSON.stringify(out)).not.toContain('sb_secret_');
  });

  it('scrubs every place an event carries text, and drops identity', () => {
    const out = scrubSentryEvent({
      user: { id: 'u', email: 'a@b.co', ip_address: '1.2.3.4' },
      server_name: 'host',
      message: 'login failed for a@b.co',
      exception: { values: [{ type: 'Error', value: `bad jwt ${JWT}`, stacktrace: { frames: [{ function: 'f' }] } }] },
      request: { url: 'https://terribleteddies.vercel.app/?access_token=x#y', headers: { Authorization: 'Bearer x' }, query_string: 'a=1' },
      extra: { nested: { email: 'a@b.co', note: 'from a@b.co', authorization: 'Bearer zzzzzzzzzz' } },
      contexts: { state: { refresh_token: 'r' } },
      breadcrumbs: [
        { category: 'fetch', data: { url: 'https://p.supabase.co/rest/v1/players?user_id=eq.1', method: 'GET' } },
        { category: 'console', message: `sent ${JWT}` },
        { category: 'navigation', data: { from: '/?code=abc', to: '/duel/XYZ?ref=1' } },
      ],
      spans: [{ description: 'GET https://p.supabase.co/rest/v1/players?user_id=eq.1', data: { 'http.url': 'https://p.supabase.co/x?apikey=k' } }],
    });
    expect(out.user).toBeUndefined();
    expect(out.server_name).toBeUndefined();
    expect(out.message).toBe('login failed for [email]');
    expect(out.exception.values[0].value).toBe('bad jwt [jwt]');
    expect(out.exception.values[0].stacktrace.frames[0].function).toBe('f');
    expect(out.request).toEqual({ url: 'https://terribleteddies.vercel.app/' });
    expect(out.extra.nested).toEqual({ note: 'from [email]' });
    expect(out.contexts.state).toEqual({});
    expect(out.breadcrumbs[0].data).toEqual({ url: 'https://p.supabase.co/rest/v1/players', method: 'GET' });
    expect(out.breadcrumbs[1].message).toBe('sent [jwt]');
    expect(out.breadcrumbs[2].data).toEqual({ from: 'https://terribleteddies.vercel.app/', to: 'https://terribleteddies.vercel.app/duel/XYZ' });
    expect(out.spans[0].description).toBe('GET https://p.supabase.co/rest/v1/players');
    expect(out.spans[0].data['http.url']).toBe('https://p.supabase.co/x');
    expect(JSON.stringify(out)).not.toMatch(/a@b\.co|eyJ|Bearer x/);
  });

  it('scrubs a web-vital metric the way it scrubs a span, and keeps the number', () => {
    const out = scrubSentryMetric({
      name: 'web_vital',
      type: 'distribution',
      value: 1234,
      unit: 'millisecond',
      attributes: {
        vital: 'LCP',
        'user.email': 'a@b.co',
        'user.id': 'u',
        note: `token ${JWT}`,
      },
    });
    expect(out.value).toBe(1234);
    expect(out.attributes.vital).toBe('LCP');
    expect(out.attributes['user.email']).toBeUndefined();
    expect(out.attributes['user.id']).toBeUndefined();
    expect(out.attributes.note).toBe('token [jwt]');
  });

  it('scrubs a streamed span the way a transaction used to be scrubbed', () => {
    const raw = {
      name: `pageload /play?access_token=${'abcdefghijklmnop'}`,
      description: `GET https://p.supabase.co/rest/v1/players?user_id=eq.1`,
      is_segment: true,
      attributes: {
        'sentry.op': 'pageload',
        'url.full': 'https://terribleteddies.vercel.app/play?access_token=abcdefghijklmnop#room',
        'url.query': 'access_token=abcdefghijklmnop',
        'url.fragment': 'room',
        'http.request.header.cookie': ['session=secret'],
        'http.request.header.apikey': 'sb_secret_abcdefghijklmnopqrstuvwxyz',
        'http.request.header.authorization': 'Bearer abcdefghijklmnop',
        'http.target': '/rest/v1/players?apikey=sb_secret_abcdefghijklmnopqrstuvwxyz&referrer=https://evil.test/a',
        'http.url': 'https://p.supabase.co/rest/v1/players?user_id=eq.1&referrer=https://evil.test/a',
        referrer: 'https://evil.test/secret',
        'client.address': '1.2.3.4',
        'user.email': 'a@b.co',
        note: 'from a@b.co',
        apikey: 'sb_secret_abcdefghijklmnopqrstuvwxyz',
      },
    };
    const span = scrubSentrySpan(raw);
    expect(span.name).toBe('pageload /play');
    expect(span.description).toBe('GET https://p.supabase.co/rest/v1/players');
    expect(span.is_segment).toBe(true);
    expect(span.attributes['sentry.op']).toBe('pageload');
    expect(span.attributes['url.full']).toBe('https://terribleteddies.vercel.app/play');
    expect(span.attributes['url.query']).toBeUndefined();
    expect(span.attributes['url.fragment']).toBeUndefined();
    expect(span.attributes['http.request.header.cookie']).toBeUndefined();
    expect(span.attributes['http.request.header.apikey']).toBeUndefined();
    expect(span.attributes['http.request.header.authorization']).toBeUndefined();
    expect(span.attributes['http.target']).toBe('/rest/v1/players');
    expect(span.attributes['http.url']).toBe('https://p.supabase.co/rest/v1/players');
    expect(span.attributes.referrer).toBeUndefined();
    expect(span.attributes['client.address']).toBeUndefined();
    expect(span.attributes['user.email']).toBeUndefined();
    expect(span.attributes.apikey).toBeUndefined();
    expect(span.attributes.note).toBe('from [email]');
    expect(JSON.stringify(span)).not.toMatch(/abcdefghijklmnop|a@b\.co|sb_secret_|1\.2\.3\.4|session=secret/);
    expect(raw.name).toContain('access_token=');
    expect(scrubSentrySpan(null)).toBeNull();
    expect(scrubSentrySpan(undefined)).toBeUndefined();
  });
});

describe('sentry gating and tags', () => {
  it('reports only from a production build with a real DSN', () => {
    expect(sentryEnabled({ PROD: true, VITE_SENTRY_DSN: DSN })).toBe(true);
    expect(sentryEnabled({ PROD: false, VITE_SENTRY_DSN: DSN })).toBe(false);
    expect(sentryEnabled({ PROD: true, VITE_SENTRY_DSN: '' })).toBe(false);
    expect(sentryEnabled({ PROD: true, VITE_SENTRY_DSN: 'nope' })).toBe(false);
  });

  it('tags the release and environment the build baked in', () => {
    expect(sentryRelease({ VITE_SENTRY_RELEASE: 'terrible-teddies@abc' })).toBe('terrible-teddies@abc');
    expect(sentryRelease({ VITE_SENTRY_RELEASE: '' })).toBeUndefined();
    expect(sentryEnvironment({ VITE_SENTRY_ENVIRONMENT: 'preview' })).toBe('preview');
    expect(sentryEnvironment({})).toBe('production');
    expect(SENTRY_TEST_PARAM).toBe('tt-sentry-test');
  });
});

// A stand-in for the SDK chunk that records how it was started.
function fakeSdk() {
  const init = vi.fn();
  const captureException = vi.fn();
  const sdk = {
    init,
    captureException,
    browserTracingIntegration: () => ({ name: 'BrowserTracing' }),
    scrubSentryEvent,
    scrubSentrySpan,
    scrubSentryMetric,
    scrubCrumb,
    withScope: (fn) => fn({ setTag() {}, setLevel() {} }),
  };
  return { init, captureException, sdk, load: vi.fn(async () => sdk) };
}

const PROD_ENV = { PROD: true, VITE_SENTRY_DSN: DSN };
// What the SDK hands the `integrations` option: its defaults, the visit
// count among them.
const DEFAULTS = [{ name: 'Breadcrumbs' }, { name: SENTRY_SESSION_INTEGRATION }, { name: 'GlobalHandlers' }];
const WITHOUT_THE_COUNT = [{ name: 'Breadcrumbs' }, { name: 'GlobalHandlers' }];
const choose = (choice) => localStorage.setItem(CONSENT_KEY, consentRecord(choice, 0));

describe('initializeSentry', () => {
  async function fresh() {
    vi.resetModules();
    return import('./sentry.js');
  }

  afterEach(() => {
    localStorage.clear();
  });

  it('does not load or init the SDK when the DSN is unset', async () => {
    const { initializeSentry } = await fresh();
    const load = vi.fn();
    initializeSentry({ PROD: true, VITE_SENTRY_DSN: '' }, load);
    initializeSentry({ PROD: true, VITE_SENTRY_DSN: 'nope' }, load);
    initializeSentry({ PROD: false, VITE_SENTRY_DSN: DSN }, load);
    expect(load).not.toHaveBeenCalled();
  });

  it('inits once, with PII off and no replay, when a production DSN is set', async () => {
    choose('granted');
    const { initializeSentry } = await fresh();
    const { init, load } = fakeSdk();
    const env = {
      ...PROD_ENV,
      VITE_SENTRY_RELEASE: 'terrible-teddies@abc',
      VITE_SENTRY_ENVIRONMENT: 'production',
    };
    initializeSentry(env, load);
    await vi.waitFor(() => expect(init).toHaveBeenCalledTimes(1));
    initializeSentry(env, load);
    expect(load).toHaveBeenCalledTimes(1);
    const opts = init.mock.calls[0][0];
    expect(opts.dsn).toBe(DSN);
    expect(opts.sendDefaultPii).toBe(false);
    expect(opts.release).toBe('terrible-teddies@abc');
    expect(opts.environment).toBe('production');
    expect(opts.replaysSessionSampleRate).toBe(0);
    expect(opts.replaysOnErrorSampleRate).toBe(0);
    expect(opts.tracePropagationTargets).toEqual([]);
    expect(opts.beforeSend).toBe(scrubSentryEvent);
    expect(opts.beforeSendSpan).toBe(scrubSentrySpan);
    expect(opts.beforeSendMetric).toBe(scrubSentryMetric);
    expect(opts.beforeBreadcrumb).toBe(scrubCrumb);
    expect(opts.beforeSendTransaction).toBeUndefined();
    expect(opts.ignoreTransactions).toBeUndefined();
    expect(opts.ignoreErrors).toEqual([
      'ResizeObserver loop limit exceeded',
      'ResizeObserver loop completed with undelivered notifications',
    ]);
    expect(opts.beforeSendSpan({
      name: 'GET https://p.supabase.co/rest/v1/players?user_id=eq.1',
      attributes: { 'sentry.op': 'http.client', 'url.full': 'https://p.supabase.co/rest/v1/players?user_id=eq.1' },
    })).toEqual({
      name: 'GET https://p.supabase.co/rest/v1/players',
      attributes: { 'sentry.op': 'http.client', 'url.full': 'https://p.supabase.co/rest/v1/players' },
    });
  });

  it('sends the deliberate test error once and takes the parameter out of the address', async () => {
    const { initializeSentry } = await fresh();
    const { sdk, captureException } = fakeSdk();
    const setTag = vi.fn();
    const setLevel = vi.fn();
    sdk.withScope = (fn) => fn({ setTag, setLevel });
    const load = vi.fn(async () => sdk);
    const previous = window.location.href;
    window.history.replaceState(window.history.state, '', '/?tt-sentry-test=1&keep=1');
    try {
      initializeSentry(PROD_ENV, load);
      await vi.waitFor(() => expect(captureException).toHaveBeenCalledTimes(1));
      const error = captureException.mock.calls[0][0];
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('Deliberate Sentry test error (tt-sentry-test)');
      expect(setTag).toHaveBeenCalledWith('deliberate_test', 'true');
      expect(setLevel).toHaveBeenCalledWith('error');
      expect(window.location.search).toBe('?keep=1');
      initializeSentry(PROD_ENV, load);
      expect(captureException).toHaveBeenCalledTimes(1);
    } finally {
      window.history.replaceState(window.history.state, '', previous);
    }
  });
});

// What an admitted device is sent. An error report goes whatever the choice
// on analytics. The visit count and the speed measurements are analytics, so
// they ride along only for a device that has allowed them.
describe('the analytics choice', () => {
  async function started(setup) {
    vi.resetModules();
    setup?.();
    const { initializeSentry } = await import('./sentry.js');
    const sdk = fakeSdk();
    initializeSentry(PROD_ENV, sdk.load);
    await vi.waitFor(() => expect(sdk.init).toHaveBeenCalledTimes(1));
    return sdk.init.mock.calls[0][0];
  }

  afterEach(() => {
    localStorage.clear();
  });

  it('adds the speed measurements and keeps the visit count once analytics are allowed', async () => {
    const opts = await started(() => choose('granted'));
    expect(opts.integrations(DEFAULTS)).toEqual([...DEFAULTS, { name: 'BrowserTracing' }]);
    expect(opts.tracesSampler()).toBe(SENTRY_TRACES_SAMPLE_RATE);
    expect(SENTRY_TRACES_SAMPLE_RATE).toBeLessThanOrEqual(0.05);
    // A sampler, not a rate: the choice is read at every trace.
    expect(opts.tracesSampleRate).toBeUndefined();
  });

  // Not asked yet, refused, a record nothing can read, a storage that will
  // not answer: none of them is a yes.
  const NOT_ALLOWED = {
    'not asked yet': () => {},
    refused: () => choose('denied'),
    'an unreadable record': () => localStorage.setItem(CONSENT_KEY, '{"v":1,"analytics":"yes"}'),
    'a blocked storage': () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('denied', 'SecurityError');
      });
    },
  };
  for (const [state, setup] of Object.entries(NOT_ALLOWED)) {
    it(`starts as an error reporter only when ${state}: no visit count, no tracing`, async () => {
      const opts = await started(setup);
      expect(opts.integrations(DEFAULTS)).toEqual(WITHOUT_THE_COUNT);
      expect(opts.tracesSampler).toBeUndefined();
      expect(opts.tracesSampleRate).toBeUndefined();
      // The errors themselves are untouched: still scrubbed, still reported.
      expect(opts.beforeSend).toBe(scrubSentryEvent);
      expect(opts.sendDefaultPii).toBe(false);
    });
  }

  it('stops sampling the moment analytics are refused, and not before', async () => {
    const opts = await started(() => choose('granted'));
    expect(opts.tracesSampler()).toBe(SENTRY_TRACES_SAMPLE_RATE);
    choose('denied');
    expect(opts.tracesSampler()).toBe(0);
    choose('granted');
    expect(opts.tracesSampler()).toBe(SENTRY_TRACES_SAMPLE_RATE);
    localStorage.clear();
    expect(opts.tracesSampler()).toBe(0);
  });

  it('does not start measuring on an Allow made after it started: that waits for the next load', async () => {
    const opts = await started(() => choose('denied'));
    choose('granted');
    expect(opts.tracesSampler).toBeUndefined();
    expect(opts.integrations(DEFAULTS)).toEqual(WITHOUT_THE_COUNT);
  });

  it('reads the choice when the SDK arrives, not when the download began', async () => {
    vi.resetModules();
    const { initializeSentry } = await import('./sentry.js');
    const { init, sdk } = fakeSdk();
    let arrive;
    const load = vi.fn(() => new Promise((resolve) => { arrive = () => resolve(sdk); }));
    initializeSentry(PROD_ENV, load);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    choose('granted');
    arrive();
    await vi.waitFor(() => expect(init).toHaveBeenCalledTimes(1));
    expect(init.mock.calls[0][0].integrations(DEFAULTS)).toEqual([...DEFAULTS, { name: 'BrowserTracing' }]);
  });
});

// The crash screen sits outside the age door (main.jsx), so a render error on
// a device that was turned away, or has not answered yet, reaches
// captureSentry like any other. Until the door has let the device in, it must
// find the reporter closed: no download, no queue.
describe('the age door', () => {
  async function loadReporter() {
    vi.resetModules();
    vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_SENTRY_DSN', DSN);
    const sdk = fakeSdk();
    const downloaded = vi.fn(() => sdk.sdk);
    vi.doMock('./sentryClient.js', downloaded);
    const reporter = await import('./sentry.js');
    return { ...reporter, ...sdk, downloaded };
  }
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock('./sentryClient.js');
    localStorage.clear();
  });

  it('downloads nothing and keeps nothing for an error on a device that has not been let in', async () => {
    const { captureSentry, initializeSentry, downloaded, init, captureException } = await loadReporter();
    captureSentry(new Error('before the door'), 'react-error-boundary');
    await settle();
    expect(downloaded).not.toHaveBeenCalled();
    // Let in afterwards, it starts with a clean slate: what was raised before
    // is not held back and sent now.
    initializeSentry();
    await vi.waitFor(() => expect(init).toHaveBeenCalledTimes(1));
    expect(captureException).not.toHaveBeenCalled();
  });

  it('reports an error once the door has let the device in', async () => {
    const { captureSentry, initializeSentry, init, captureException } = await loadReporter();
    initializeSentry();
    await vi.waitFor(() => expect(init).toHaveBeenCalledTimes(1));
    const error = new Error('after the door');
    captureSentry(error, 'react-error-boundary');
    expect(captureException).toHaveBeenCalledWith(error, { tags: { context: 'react-error-boundary' } });
  });

  it('holds an error raised while the SDK is still arriving, and sends it once', async () => {
    const { captureSentry, initializeSentry, init, captureException } = await loadReporter();
    initializeSentry();
    const error = new Error('while it loads');
    captureSentry(error, 'react-error-boundary');
    await vi.waitFor(() => expect(captureException).toHaveBeenCalledTimes(1));
    expect(init).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, { tags: { context: 'react-error-boundary' } });
  });

  it('still reports nothing from a development build or one with no DSN, door or not', async () => {
    for (const [name, value] of [['PROD', false], ['VITE_SENTRY_DSN', '']]) {
      const { captureSentry, initializeSentry, downloaded } = await loadReporter();
      vi.stubEnv(name, value);
      initializeSentry();
      captureSentry(new Error('not in production'), 'react-error-boundary');
      await settle();
      expect(downloaded, `${name}=${String(value)}`).not.toHaveBeenCalled();
    }
  });
});

// The visit-count filter names an integration inside the SDK. If an upgrade
// renames it the filter matches nothing, and the SDK starts counting visits
// for devices that refused, with no error to say so.
describe('the SDK that is installed', () => {
  it('still has the visit count as a default integration, under the name the filter drops', () => {
    const names = getDefaultIntegrations({}).map((integration) => integration.name);
    expect(names).toContain(SENTRY_SESSION_INTEGRATION);
  });
});
