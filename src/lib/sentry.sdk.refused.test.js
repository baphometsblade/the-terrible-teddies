import { describe, it, expect, vi, afterEach } from 'vitest';
import { CONSENT_KEY, consentRecord } from './consent';

// The installed SDK, started the way sentry.js starts it, with only its
// transport stood in for. This is what the Privacy page promises a player who
// pressed Refuse: the error report goes, and no count of visits and no speed
// measurement does.
//
// One scenario per file, on purpose. The SDK installs each integration once
// per process, so a second Sentry.init in the same module graph never starts
// the visit count again, and a "nothing was sent" check run after another init
// would pass for that reason and no other. sentry.sdk.allowed.test.js is the
// same run for a device that allowed analytics, and shows the SDK does count
// visits when it is let.

const DSN = 'https://abc123@o1.ingest.us.sentry.io/12';

const settle = () => new Promise((resolve) => { setTimeout(resolve, 50); });

describe('the real SDK, for a device that refused analytics', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('sends the error, scrubbed, and nothing else', async () => {
    localStorage.setItem(CONSENT_KEY, consentRecord('denied', 0));
    // A production build, as the player gets it. The SDK sends no visit count
    // without a release, so without one this test would pass for the wrong
    // reason; the build bakes one in from Vercel's commit.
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
    // Past the SDK's own idle callbacks, which is where the visit count goes out.
    await settle();
    captureSentry(new Error('login failed for a@b.co'), 'react-error-boundary');
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
    await settle();

    const items = sent.flatMap((envelope) => envelope[1]);
    expect(items.map(([header]) => header.type)).toEqual(['event']);
    const event = items[0][1];
    expect(event.tags).toMatchObject({ context: 'react-error-boundary' });
    expect(event.exception.values[0].value).toBe('login failed for [email]');
    expect(JSON.stringify(event)).not.toContain('a@b.co');
    expect(event.user).toBeUndefined();
  });
});
