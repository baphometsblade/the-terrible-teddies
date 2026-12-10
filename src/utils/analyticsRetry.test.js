import { vi } from 'vitest';
import { CONSENT_KEY, consentRecord } from '@/lib/consent';

// The buffered-load path in its own file: analytics.js holds module-level state
// (`ph`, `loading`, the attempt counter), so exercising a FAILED init has to
// start from a fresh module registry — analytics.test.js leaves the SDK loaded.
const freshAnalytics = async (initImpl) => {
  vi.resetModules();
  const init = vi.fn(initImpl);
  const capture = vi.fn();
  vi.doMock('posthog-js', () => ({
    default: { init, capture, identify: vi.fn(), reset: vi.fn() },
  }));
  const mod = await import('./analytics');
  return { ...mod, init, capture };
};

const failing = () => { throw new Error('SDK unavailable'); };

beforeEach(() => {
  localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test_key');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock('posthog-js');
});

// A failed load used to be permanent: `loading` stayed set, so every later
// initializePostHog() returned at the in-flight guard and the pending buffer —
// which exists to hold exactly the early crash reports — filled and was never
// drained. One flaky chunk fetch cost the deploy all of its telemetry.
describe('posthog init failure recovery', () => {
  it('re-arms the load on a later event and ships what was buffered', async () => {
    const { default: analytics, initializePostHog, trackEvent, init, capture } = await freshAnalytics(failing);

    await initializePostHog();
    expect(init).toHaveBeenCalledTimes(1);
    expect(capture).not.toHaveBeenCalled();

    // Recorded while the SDK is down: must be queued, and must re-arm the load.
    analytics.trackError(new Error('early crash'), 'boot');
    await vi.waitFor(() => expect(init).toHaveBeenCalledTimes(2));

    init.mockImplementation(() => {});
    trackEvent('later_event');
    await vi.waitFor(() => expect(capture).toHaveBeenCalled());

    const names = capture.mock.calls.map(([name]) => name);
    expect(names).toContain('exception');   // the buffered crash report shipped
    expect(names).toContain('later_event');
  });

  it('stops retrying after a bounded number of attempts', async () => {
    const { initializePostHog, trackEvent, init } = await freshAnalytics(failing);

    await initializePostHog();
    for (let i = 0; i < 25; i += 1) trackEvent(`e${i}`);
    await vi.waitFor(() => expect(init.mock.calls.length).toBeGreaterThan(1));
    await Promise.resolve();

    // A permanently blocked SDK (ad blocker, CSP) must not re-import on every
    // single event for the rest of the session.
    expect(init.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('does not load the SDK before analytics are allowed', async () => {
    localStorage.removeItem(CONSENT_KEY);
    const { initializePostHog, init } = await freshAnalytics(() => {});
    await initializePostHog();
    expect(init).not.toHaveBeenCalled();
  });

  it('never loads the SDK at all without a key', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', '');
    const { initializePostHog, trackEvent, init } = await freshAnalytics(() => {});

    await initializePostHog();
    trackEvent('anything');
    await Promise.resolve();

    expect(init).not.toHaveBeenCalled();
  });
});

// trackEvent's onSent says the SDK itself has the event: its capture was
// called. An event only queued here may never leave (no key, a chunk that
// fails to load, a tab closed first), and the closed till's poll said "Your
// pick is counted" of picks that were only queued.
describe('an event\'s onSent', () => {
  it('runs once the loaded SDK has the event', async () => {
    const { initializePostHog, trackEvent, capture } = await freshAnalytics(() => {});
    await initializePostHog();
    const order = [];
    capture.mockImplementation((name) => order.push(`capture ${name}`));
    trackEvent('gem_interest', { bundle: 'gems_large' }, () => order.push('sent'));
    expect(order).toEqual(['capture gem_interest', 'sent']);
  });

  it('runs for a queued event only when the queue drains into the SDK', async () => {
    const { initializePostHog, trackEvent, capture } = await freshAnalytics(() => {});
    const onSent = vi.fn(() => expect(capture).toHaveBeenCalledWith('gem_interest', { bundle: 'none' }));
    trackEvent('gem_interest', { bundle: 'none' }, onSent);
    await Promise.resolve();
    expect(onSent).not.toHaveBeenCalled();
    await initializePostHog();
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it('never runs for an event the player refused', async () => {
    const { initializePostHog, trackEvent, dropQueuedAnalytics, capture } = await freshAnalytics(() => {});
    localStorage.setItem(CONSENT_KEY, consentRecord('denied', 0));
    const refused = vi.fn();
    trackEvent('refused', {}, refused);
    // Queued while allowed, then refused: Settings drops the queue.
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    const dropped = vi.fn();
    trackEvent('dropped', {}, dropped);
    dropQueuedAnalytics();
    // Queued while the SDK loads, and refused before it arrives.
    const starting = initializePostHog();
    const late = vi.fn();
    trackEvent('late', {}, late);
    localStorage.setItem(CONSENT_KEY, consentRecord('denied', 0));
    await starting;
    expect(capture).not.toHaveBeenCalled();
    for (const onSent of [refused, dropped, late]) expect(onSent).not.toHaveBeenCalled();
  });

  it('never runs for an event the full queue dropped', async () => {
    const { initializePostHog, trackEvent, capture } = await freshAnalytics(() => {});
    const kept = vi.fn();
    trackEvent('kept', {}, kept);
    for (let i = 1; i < 50; i += 1) trackEvent(`filler${i}`);
    const overflow = vi.fn();
    trackEvent('overflow', {}, overflow);
    await initializePostHog();
    expect(capture).toHaveBeenCalledTimes(50);
    expect(capture).not.toHaveBeenCalledWith('overflow', {});
    expect(kept).toHaveBeenCalledTimes(1);
    expect(overflow).not.toHaveBeenCalled();
  });

  it('keeps a failing onSent to itself', async () => {
    const { initializePostHog, trackEvent, capture } = await freshAnalytics(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = () => { throw new Error('a listener\'s bug'); };
    const next = vi.fn();
    trackEvent('first', {}, failing);
    trackEvent('second', {}, next);
    await initializePostHog();
    expect(capture.mock.calls.map(([name]) => name)).toEqual(['first', 'second']);
    expect(next).toHaveBeenCalledTimes(1);
    expect(() => trackEvent('third', {}, failing)).not.toThrow();
    expect(capture).toHaveBeenLastCalledWith('third', {});
  });
});
