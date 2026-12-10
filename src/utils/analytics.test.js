import { vi } from 'vitest';

// The identity the SDK holds for this device, as its two getters report it.
const held = vi.hoisted(() => ({ distinctId: undefined, state: undefined }));

// posthog-js has real network side effects; stub capture so tests can assert
// on what analytics actually sends without touching the network.
vi.mock('posthog-js', () => ({
  default: {
    init: vi.fn(),
    capture: vi.fn(),
    identify: vi.fn(),
    reset: vi.fn(),
    get_distinct_id: () => held.distinctId,
    get_property: (name) => (name === '$user_state' ? held.state : undefined),
  },
}));

import posthog from 'posthog-js';
import { CONSENT_KEY, consentRecord } from '@/lib/consent';
import analytics, { initializePostHog } from './analytics';

// posthog-js is now loaded dynamically (it is 225 kB and inert without a key),
// so the module binding is null until initializePostHog resolves. Await it
// here with a stubbed key so these tests exercise the real init path instead
// of the pre-load buffer — without this every assertion below would be
// checking a queued entry rather than a call to the mock.
beforeEach(async () => {
  localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test_key');
  await initializePostHog();
  posthog.capture.mockClear();
  posthog.identify.mockClear();
  posthog.reset.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('analytics.trackError', () => {
  it('defaults to non-fatal', () => {
    analytics.trackError(new Error('boom'), 'gem_purchase');
    expect(posthog.capture).toHaveBeenCalledWith(
      'exception',
      expect.objectContaining({ fatal: false, context: 'gem_purchase' })
    );
  });

  it('marks a caller-flagged crash as fatal (ErrorBoundary usage)', () => {
    analytics.trackError(new Error('render crash'), 'react-error-boundary', true);
    expect(posthog.capture).toHaveBeenCalledWith(
      'exception',
      expect.objectContaining({ fatal: true, context: 'react-error-boundary' })
    );
  });

  it('stringifies non-Error values safely', () => {
    analytics.trackError('plain string error', 'ctx');
    const [, payload] = posthog.capture.mock.calls.at(-1);
    expect(payload.description).toBe('plain string error');
  });
});

describe('analytics.trackBeginCheckout (purchase-funnel middle)', () => {
  it('emits a GA4 begin_checkout event with the bundle as a USD line item', () => {
    analytics.trackBeginCheckout({ bundleId: 'gems_mega', gems: 3000, price: 49.99 });
    expect(posthog.capture).toHaveBeenCalledWith(
      'begin_checkout',
      expect.objectContaining({
        currency: 'USD',
        value: 49.99,
        items: [expect.objectContaining({ item_id: 'gems_mega', price: 49.99, quantity: 1 })],
      })
    );
  });
});

describe('analytics.identify / reset (per-user attribution)', () => {
  it('identifies with the user id and no PII', () => {
    analytics.identify('11111111-1111-4111-8111-111111111111');
    expect(posthog.identify).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', {});
  });

  it('ignores a falsy user id (no anonymous identify)', () => {
    analytics.identify(undefined);
    expect(posthog.identify).not.toHaveBeenCalled();
  });

  it('reset clears the identity on logout', () => {
    analytics.reset();
    expect(posthog.reset).toHaveBeenCalled();
  });
});

// App calls this once auth has settled, with the account's id or null. What
// it does depends on who the SDK already holds for this device.
describe('analytics.syncIdentity', () => {
  const UID = '11111111-1111-4111-8111-111111111111';
  const OTHER = '22222222-2222-4222-8222-222222222222';
  const hold = (distinctId, state) => Object.assign(held, { distinctId, state });
  afterEach(() => hold(undefined, undefined));

  it('leaves a guest with the anonymous id it has', () => {
    hold('anon-id', 'anonymous');
    analytics.syncIdentity(null);
    expect(posthog.reset).not.toHaveBeenCalled();
    expect(posthog.identify).not.toHaveBeenCalled();
  });

  it('lets go of an account no session holds any more', () => {
    hold(UID, 'identified');
    analytics.syncIdentity(null);
    expect(posthog.reset).toHaveBeenCalledTimes(1);
    expect(posthog.identify).not.toHaveBeenCalled();
  });

  it('does not identify a player the SDK already holds', () => {
    hold(UID, 'identified');
    analytics.syncIdentity(UID);
    expect(posthog.reset).not.toHaveBeenCalled();
    expect(posthog.identify).not.toHaveBeenCalled();
  });

  it('identifies a guest who signs in, by the id alone', () => {
    hold('anon-id', 'anonymous');
    analytics.syncIdentity(UID);
    expect(posthog.reset).not.toHaveBeenCalled();
    expect(posthog.identify).toHaveBeenCalledWith(UID);
  });

  it('starts afresh before identifying another account', () => {
    hold(OTHER, 'identified');
    analytics.syncIdentity(UID);
    expect(posthog.reset).toHaveBeenCalledTimes(1);
    expect(posthog.identify).toHaveBeenCalledWith(UID);
    expect(posthog.reset.mock.invocationCallOrder[0]).toBeLessThan(posthog.identify.mock.invocationCallOrder[0]);
  });

  it('does nothing once analytics have been refused', () => {
    localStorage.setItem(CONSENT_KEY, consentRecord('denied', 0));
    hold(UID, 'identified');
    analytics.syncIdentity(null);
    analytics.syncIdentity(OTHER);
    expect(posthog.reset).not.toHaveBeenCalled();
    expect(posthog.identify).not.toHaveBeenCalled();
  });
});

// productEvents and the screens call methods on the default export. A mock in
// platform.test.js once stood in a trackEvent the real object did not have, so
// every product event threw a TypeError as soon as a key was set and the Shop
// crashed for each player who had allowed analytics. Every analytics.<method>()
// call in src must name a function the real export carries.
describe('the default export', () => {
  it('carries every method src calls on it', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join, resolve } = await import('node:path');
    const root = resolve(__dirname, '..');
    const walk = (dir) => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name.startsWith('__') ? [] : walk(path);
      return /\.(jsx?|tsx?)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
    });
    const called = new Set();
    for (const file of walk(root)) {
      const text = readFileSync(file, 'utf8');
      if (!/import analytics\b/.test(text)) continue;
      for (const m of text.matchAll(/\banalytics\.([A-Za-z]+)\s*\(/g)) called.add(m[1]);
    }
    expect(called.size).toBeGreaterThan(0);
    expect(called).toContain('trackEvent');
    for (const method of called) expect(typeof analytics[method], method).toBe('function');
  });

  it('sends a raw event through trackEvent', () => {
    analytics.trackEvent('shop_view', { tab: 'gems' });
    expect(posthog.capture).toHaveBeenCalledWith('shop_view', { tab: 'gems' });
  });
});
