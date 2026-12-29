// Error monitoring. The SDK is fetched only in a production build whose
// VITE_SENTRY_DSN is a real DSN, and only for a device the age door has let in.
// initializeSentry is the one call that lets a device in, and DoorGate makes it
// from the same place it starts analytics. Until it has run, nothing here
// downloads the SDK, keeps an error or sends one, whoever asks: the crash screen
// sits outside the door, so a render error on a device that was turned away, or
// has not answered yet, reaches captureSentry like any other and must find it
// closed. A deploy with no DSN never downloads the SDK and never calls
// Sentry.init. Source maps are built hidden and are not served; see
// vite.config.js.
//
// For a device that is let in, what goes out is split by the analytics choice
// (src/lib/consent.js), because the two are not the same kind of thing:
//   - an error report goes whatever the choice. It is how a crash is found,
//     and it carries the scrubbed error, not the player (sentryScrub.js);
//   - a count of visits and speed measurements describe how the game is used.
//     They are analytics, like PostHog's, and follow Allow and Refuse: unless
//     analytics are allowed the SDK starts without them.
// The Privacy page says the same in words (LegalPage.jsx).

import { noteFailure } from './supabaseHealth.js';
import { readConsent } from './consent.js';

export const SENTRY_CONNECT_SRC = Object.freeze([
  'https://*.ingest.sentry.io',
  'https://*.ingest.us.sentry.io',
]);

const DSN_RE = /^https:\/\/[0-9a-f]+@[\w.-]+\/\d+$/i;

const queue = [];
const MAX_QUEUE = 10;
let client = null;
let starting = false;
// Whether the age door has let this device in. Set by initializeSentry and by
// nothing else, so a device the door turned away, or has not answered, never
// downloads the SDK and never queues an error to send later.
let admitted = false;

// The four build variables this file reads, each by name. Vite puts an object
// of every VITE_ variable in the bundle wherever import.meta.env is passed
// whole, and Vercel's hold the commit message (src/utils/envGuard.test.js).
const buildEnv = () => ({
  PROD: import.meta.env.PROD,
  VITE_SENTRY_DSN: import.meta.env.VITE_SENTRY_DSN,
  VITE_SENTRY_RELEASE: import.meta.env.VITE_SENTRY_RELEASE,
  VITE_SENTRY_ENVIRONMENT: import.meta.env.VITE_SENTRY_ENVIRONMENT,
});

export function readSentryDsn(env = buildEnv()) {
  const raw = String(env?.VITE_SENTRY_DSN ?? '').trim();
  return DSN_RE.test(raw) ? raw : '';
}

// Release and environment are baked in by vite.config.js from Vercel's build
// variables (the commit SHA, and production / preview).
export const sentryRelease = (env = buildEnv()) => String(env?.VITE_SENTRY_RELEASE ?? '').trim() || undefined;
export const sentryEnvironment = (env = buildEnv()) => String(env?.VITE_SENTRY_ENVIRONMENT ?? '').trim() || 'production';

// Monitoring runs in production builds only: dev and the test suites never
// report, whatever the env holds.
export const sentryEnabled = (env = buildEnv()) => Boolean(env?.PROD) && Boolean(readSentryDsn(env));

// Performance traces: one visit in twenty, and only while analytics are
// allowed. The Privacy page derives its "one visit in N" from this number.
export const SENTRY_TRACES_SAMPLE_RATE = 0.05;

// The SDK counts every page load as a "session" (release health) through a
// default integration, and sends that count to Sentry whatever else is set. A
// count of visits is analytics, so it is dropped unless they are allowed.
// sentry.test.js reads the installed SDK and fails if an upgrade renames the
// integration: a filter that matches nothing would start counting visits
// again with no error anywhere.
export const SENTRY_SESSION_INTEGRATION = 'BrowserSession';

// Whether the device has allowed analytics. Asked when the SDK starts, and
// again each time it samples a trace, so a Refuse in Settings stops them at
// once instead of at the next reload.
const analyticsAllowed = () => readConsent() === 'granted';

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

const loadSdk = () => import('./sentryClient.js');

// Starts the SDK, once. The callers settle whether the device may be sent
// anything at all; this settles what an admitted device is sent.
function start(env, load) {
  if (client || starting || typeof window === 'undefined') return;
  if (!sentryEnabled(env)) return;
  const dsn = readSentryDsn(env);
  starting = true;
  Promise.resolve()
    .then(load)
    .then((Sentry) => {
      // Asked now, not when the download began: a choice made while the SDK
      // arrives counts.
      const measure = analyticsAllowed();
      Sentry.init({
        dsn,
        release: sentryRelease(env),
        environment: sentryEnvironment(env),
        sendDefaultPii: false,
        // Errors go either way. Allowed, the SDK also times the page load and
        // keeps its page-load count; otherwise it starts without both, and
        // without the tracing integration at all. No trace headers go to any
        // other origin (Supabase, PostHog), so no CORS preflight changes.
        integrations: (defaults) => (measure
          ? [...defaults, Sentry.browserTracingIntegration()]
          : defaults.filter((integration) => integration.name !== SENTRY_SESSION_INTEGRATION)),
        // A sampler rather than a rate, so the choice is read at every trace.
        ...(measure ? { tracesSampler: () => (analyticsAllowed() ? SENTRY_TRACES_SAMPLE_RATE : 0) } : {}),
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

// The one way in, called by DoorGate once the door has let the device in (a
// returning player's stored pass, or a first pass as the door swings). Nothing
// else calls it: a call from anywhere else would admit a device the door has
// not. `env` and `load` are for tests, which pass their own `load` so a missing
// DSN can be shown never to fetch the SDK. Production uses the defaults.
export function initializeSentry(env = buildEnv(), load = loadSdk) {
  admitted = true;
  start(env, load);
}

// A crash on a device the door has not let in is dropped on the spot, not held
// for a pass that may never come: the crash screen sits outside the door, so
// this is the way a turned-away device's error would otherwise leave it.
export function captureSentry(error, context) {
  try {
    if (!admitted || !sentryEnabled()) return;
    if (client) {
      client.captureException(error, context ? { tags: { context } } : undefined);
      return;
    }
    if (queue.length < MAX_QUEUE) queue.push([error, context]);
    start(buildEnv(), loadSdk);
  } catch (err) {
    console.error('Failed to report an error:', err);
  }
}
