import { describe, it, expect, vi } from 'vitest';
import { sentryEnabled, sentryRelease, sentryEnvironment, SENTRY_TEST_PARAM } from './sentry';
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

describe('initializeSentry', () => {
  async function fresh() {
    vi.resetModules();
    return import('./sentry.js');
  }

  it('does not load or init the SDK when the DSN is unset', async () => {
    const { initializeSentry } = await fresh();
    const load = vi.fn();
    initializeSentry({ PROD: true, VITE_SENTRY_DSN: '' }, load);
    initializeSentry({ PROD: true, VITE_SENTRY_DSN: 'nope' }, load);
    initializeSentry({ PROD: false, VITE_SENTRY_DSN: DSN }, load);
    expect(load).not.toHaveBeenCalled();
  });

  it('inits once, with PII off and no replay, when a production DSN is set', async () => {
    const { initializeSentry } = await fresh();
    const init = vi.fn();
    const load = vi.fn(async () => ({
      init,
      browserTracingIntegration: () => ({ name: 'BrowserTracing' }),
      scrubSentryEvent,
      scrubSentrySpan,
      scrubSentryMetric,
      scrubCrumb,
      captureException: vi.fn(),
      withScope: (fn) => fn({ setTag() {}, setLevel() {} }),
    }));
    const env = {
      PROD: true,
      VITE_SENTRY_DSN: DSN,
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
    expect(opts.tracesSampleRate).toBeLessThanOrEqual(0.05);
    expect(opts.replaysSessionSampleRate).toBe(0);
    expect(opts.replaysOnErrorSampleRate).toBe(0);
    expect(opts.integrations).toEqual([{ name: 'BrowserTracing' }]);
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
    const captureException = vi.fn();
    const setTag = vi.fn();
    const setLevel = vi.fn();
    const previous = window.location.href;
    window.history.replaceState(window.history.state, '', '/?tt-sentry-test=1&keep=1');
    const load = vi.fn(async () => ({
      init: vi.fn(),
      browserTracingIntegration: () => ({ name: 'BrowserTracing' }),
      scrubSentryEvent,
      scrubSentrySpan,
      scrubSentryMetric,
      scrubCrumb,
      captureException,
      withScope: (fn) => fn({ setTag, setLevel }),
    }));
    try {
      initializeSentry({ PROD: true, VITE_SENTRY_DSN: DSN }, load);
      await vi.waitFor(() => expect(captureException).toHaveBeenCalledTimes(1));
      const error = captureException.mock.calls[0][0];
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('Deliberate Sentry test error (tt-sentry-test)');
      expect(setTag).toHaveBeenCalledWith('deliberate_test', 'true');
      expect(setLevel).toHaveBeenCalledWith('error');
      expect(window.location.search).toBe('?keep=1');
      initializeSentry({ PROD: true, VITE_SENTRY_DSN: DSN }, load);
      expect(captureException).toHaveBeenCalledTimes(1);
    } finally {
      window.history.replaceState(window.history.state, '', previous);
    }
  });
});
