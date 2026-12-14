// Error monitoring. The SDK is fetched only in a production build whose
// VITE_SENTRY_DSN is a real DSN, and only after the age door has let the device in (DoorGate calls
// initializeSentry from the same place it starts analytics). A deploy with
// no DSN never downloads it and never calls Sentry.init. Source maps are
// built hidden and are not served; see vite.config.js.

import { noteFailure } from './supabaseHealth.js';

export const SENTRY_CONNECT_SRC = Object.freeze([
  'https://*.ingest.sentry.io',
  'https://*.ingest.us.sentry.io',
]);

const DSN_RE = /^https:\/\/[0-9a-f]+@[\w.-]+\/\d+$/i;

const queue = [];
const MAX_QUEUE = 10;
let client = null;
let starting = false;

export function readSentryDsn(env = import.meta.env) {
  const raw = String(env?.VITE_SENTRY_DSN ?? '').trim();
  return DSN_RE.test(raw) ? raw : '';
}

// Release and environment are baked in by vite.config.js from Vercel's build
// variables (the commit SHA, and production / preview).
export const sentryRelease = (env = import.meta.env) => String(env?.VITE_SENTRY_RELEASE ?? '').trim() || undefined;
export const sentryEnvironment = (env = import.meta.env) => String(env?.VITE_SENTRY_ENVIRONMENT ?? '').trim() || 'production';

// Monitoring runs in production builds only: dev and the test suites never
// report, whatever the env holds.
export const sentryEnabled = (env = import.meta.env) => Boolean(env?.PROD) && Boolean(readSentryDsn(env));

export const SENTRY_TEST_PARAM = 'tt-sentry-test';

// A deliberate, invisible test error, so a deploy can be checked end to end:
// load the site with ?tt-sentry-test=1. It is captured, never thrown (the
// player sees nothing), once per page, and the parameter is taken out of the
// address bar. A named function so the stack shows a readable frame.
function sentryDeliberateTestError() {
  return new Error('Deliberate Sentry test error (tt-sentry-test)');
}

function reportTestErrorOnce(Sentry) {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get(SENTRY_TEST_PARAM) !== '1') return;
    url.searchParams.delete(SENTRY_TEST_PARAM);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    Sentry.withScope((scope) => {
      scope.setTag('deliberate_test', 'true');
      scope.setLevel('error');
      Sentry.captureException(sentryDeliberateTestError());
    });
  } catch {
    // A test hook never breaks the page.
  }
}

const flush = () => {
  if (!client) return;
  for (const [error, context] of queue.splice(0)) {
    client.captureException(error, context ? { tags: { context } } : undefined);
  }
};

// `load` is the dynamic import. Tests pass their own so a missing DSN can
// be shown to never fetch the SDK. Production uses the default.
export function initializeSentry(env = import.meta.env, load = () => import('./sentryClient.js')) {
  if (client || starting || typeof window === 'undefined') return;
  if (!sentryEnabled(env)) return;
  const dsn = readSentryDsn(env);
  starting = true;
  Promise.resolve()
    .then(load)
    .then((Sentry) => {
      Sentry.init({
        dsn,
        release: sentryRelease(env),
        environment: sentryEnvironment(env),
        sendDefaultPii: false,
        // Performance: one page load in twenty. No trace headers go to any
        // other origin (Supabase, PostHog), so no CORS preflight changes.
        integrations: [Sentry.browserTracingIntegration()],
        tracesSampleRate: 0.05,
        tracePropagationTargets: [],
        // Session Replay is not loaded at all (privacy and quota).
        replaysSessionSampleRate: 0,
        replaysOnErrorSampleRate: 0,
        maxBreadcrumbs: 50,
        // Stream mode is the SDK default and does not emit transaction
        // events, so beforeSendTransaction and ignoreTransactions never run
        // and the SDK warns if they are set. Span names and attributes are
        // scrubbed in beforeSendSpan instead. There is no ignoreTransactions
        // list to move; the ResizeObserver noise filter below is ignoreErrors
        // and still applies to error events. Error events still go through
        // beforeSend.
        beforeSend: Sentry.scrubSentryEvent,
        beforeSendSpan: Sentry.scrubSentrySpan,
        beforeSendMetric: Sentry.scrubSentryMetric,
        beforeBreadcrumb: Sentry.scrubCrumb,
        ignoreErrors: [
          // Browser noise with no stack and nothing to fix.
          'ResizeObserver loop limit exceeded',
          'ResizeObserver loop completed with undelivered notifications',
        ],
      });
      client = Sentry;
      flush();
      reportTestErrorOnce(Sentry);
      if (typeof Sentry.reportWebVital === 'function') {
        import('./webVitals.js')
          .then(({ observeWebVitals }) => observeWebVitals(Sentry.reportWebVital))
          .catch(() => {});
      }
    })
    .catch((error) => {
      starting = false;
      noteFailure();
      console.error('Failed to start error monitoring:', error);
    });
}

export function captureSentry(error, context) {
  try {
    if (!sentryEnabled()) return;
    if (client) {
      client.captureException(error, context ? { tags: { context } } : undefined);
      return;
    }
    if (queue.length < MAX_QUEUE) queue.push([error, context]);
    initializeSentry();
  } catch (err) {
    console.error('Failed to report an error:', err);
  }
}
