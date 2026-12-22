import { hasAnalyticsConsent } from './consent.js';

// The budgets Lighthouse CI asserts, and the same numbers the in-page
// reporter compares a live visit against. Milliseconds, except CLS which is
// the unitless layout-shift score. Keep lighthouserc.json in step with the
// two audits it can measure without a click (LCP and CLS); platform.test.js
// fails if they drift.
export const WEB_VITALS_BUDGET = Object.freeze({
  LCP: 4000,
  INP: 200,
  CLS: 0.1,
  FCP: 2500,
  TTFB: 1800,
});

export function budgetFor(metric) {
  const value = WEB_VITALS_BUDGET[metric];
  return typeof value === 'number' ? value : null;
}

export function overBudget(metric, value) {
  const cap = budgetFor(metric);
  if (cap == null || typeof value !== 'number' || !Number.isFinite(value)) return false;
  return value > cap;
}

let started = false;

const VITAL_NAMES = new Set(['LCP', 'INP', 'CLS', 'FCP', 'TTFB']);

/**
 * The payload Sentry's metrics API accepts for one vital, or null when the
 * sample is not one of the five. No URL, no account, no free text.
 */
export function vitalMetric(metric) {
  if (!metric || !VITAL_NAMES.has(metric.name)) return null;
  const value = metric.value;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1e7) return null;
  return {
    name: 'web_vital',
    value: metric.name === 'CLS' ? Math.round(value * 1000) / 1000 : Math.round(value),
    unit: metric.name === 'CLS' ? 'none' : 'millisecond',
    attributes: { vital: metric.name },
  };
}

function watchVitals(onMetric) {
  return import('web-vitals').then(({ onLCP, onINP, onCLS, onFCP, onTTFB }) => {
    const report = (metric) => {
      const value = metric.name === 'CLS'
        ? Math.round(metric.value * 1000) / 1000
        : Math.round(metric.value);
      onMetric({ name: metric.name, value });
    };
    onLCP(report);
    onINP(report);
    onCLS(report);
    onFCP(report);
    onTTFB(report);
  });
}

/**
 * Measure on this page, with no consent check. The caller decides who may
 * hear it. Sentry starts this after the age door, the same gate as errors.
 * Product analytics keeps its own consent check in `startWebVitals`.
 */
export function observeWebVitals(onMetric) {
  if (typeof window === 'undefined' || typeof onMetric !== 'function') return;
  watchVitals(onMetric).catch(() => {});
}

/** Measure once consent and the product-analytics switch both say yes. */
export function startWebVitals(track) {
  if (started || typeof window === 'undefined') return;
  if (!hasAnalyticsConsent()) return;
  if (typeof track !== 'function') return;
  started = true;
  watchVitals((metric) => {
    track('web_vital', {
      metric: metric.name,
      value: metric.value,
      over_budget: overBudget(metric.name, metric.value),
    });
  }).catch(() => {
    started = false;
  });
}

/** Test hook. */
export function resetWebVitalsForTests() {
  started = false;
}
