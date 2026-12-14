// The Sentry SDK, as only the pieces this app uses. Imported dynamically by
// src/lib/sentry.js, so none of it is on the first paint, and imported by
// name (not `import('@sentry/react')` as a namespace) so the bundler can drop
// every integration the app never turns on: Session Replay, Feedback,
// Canvas, profiling. That is most of the package.
import { metrics } from '@sentry/react';
import { vitalMetric } from './webVitals.js';

export {
  init,
  captureException,
  captureMessage,
  withScope,
  browserTracingIntegration,
} from '@sentry/react';
export { scrubSentryEvent, scrubSentrySpan, scrubSentryMetric, scrubCrumb } from './sentryScrub.js';

// Every visit, not only the one-in-twenty pageload span Browser Tracing
// already attaches LCP / INP / CLS to. The five numbers and a fixed name.
// Nothing else: no URL, no account. `beforeSendMetric` runs the same scrub
// as a span, in case the SDK attaches a scope attribute.
export function reportWebVital(metric) {
  const payload = vitalMetric(metric);
  if (!payload) return;
  metrics.distribution(payload.name, payload.value, {
    unit: payload.unit,
    attributes: payload.attributes,
  });
}
