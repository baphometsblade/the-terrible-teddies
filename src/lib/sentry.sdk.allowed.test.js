import { describe, it, expect, vi, afterEach } from 'vitest';
import { CONSENT_KEY, consentRecord } from './consent';

// The same run as sentry.sdk.refused.test.js, for a device that allowed
// analytics. It is the control for that file: it shows the installed SDK does
// send a count of visits when sentry.js lets it, so "nothing but the error"
// over there means the filter worked, not that this SDK, or this jsdom, never
// sends one. One scenario per file; see that file for why.

const DSN = 'https://abc123@o1.ingest.us.sentry.io/12';

describe('the real SDK, for a device that allowed analytics', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('sends the visit count as well as the error', async () => {
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_SENTRY_DSN', DSN);
    vi.stubEnv('VITE_SENTRY_RELEASE', 'terrible-teddies@test');
    const sent = [];
    const transport = () => ({
      send: async (envelope) => { sent.push(envelope); return { statusCode: 200 }; },
      flush: async () => true,
    });
    const real = await import('./sentryClient.js');
    const init = vi.fn((options) => real.init({ ...options, transport }));
    const { initializeSentry, captureSentry } = await import('./sentry.js');

    initializeSentry(undefined, async () => ({ ...real, init }));
    await vi.waitFor(() => expect(init).toHaveBeenCalledTimes(1));
    captureSentry(new Error('boom'), 'react-error-boundary');

    const types = () => sent.flatMap((envelope) => envelope[1]).map(([header]) => header.type);
    await vi.waitFor(() => {
      expect(types()).toContain('session');
      expect(types()).toContain('event');
    });
  });
});
