import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import LegalPage from './LegalPage';
import { PAYMENT_PROCESSOR_LABEL } from '@/lib/paymentProvider';
import { SENTRY_TRACES_SAMPLE_RATE } from '@/lib/sentry';
import { scrubSentryEvent } from '@/lib/sentryScrub';

// Claims against reality for the two public pages. They may name only the
// processor this build's till really uses, say plainly while it is shut, and
// describe the crash reporter and what Refuse covers only when the build
// really has one and as the code really behaves (sentry.test.js and the
// real-SDK runs beside it pin the behaviour; this pins the words to it).

const DSN = 'https://abc123@o1.ingest.us.sentry.io/12';

let host;
let root;
const pageText = (kind) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(LegalPage, { kind })));
  const text = host.textContent.replace(/\s+/g, ' ');
  act(() => root.unmount());
  host.remove();
  return text;
};

const source = (file) => readFileSync(join(process.cwd(), file), 'utf8');
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the card processor', () => {
  for (const [provider, label] of Object.entries(PAYMENT_PROCESSOR_LABEL)) {
    it(`${provider}: names ${label}, and no other processor`, () => {
      vi.stubEnv('VITE_PAYMENT_PROVIDER', provider);
      for (const kind of ['terms', 'privacy']) {
        const text = pageText(kind);
        expect(text, `${kind} names ${label}`).toContain(label);
        for (const other of Object.values(PAYMENT_PROCESSOR_LABEL)) {
          if (other !== label) expect(text, `${kind} must not name ${other}`).not.toContain(other);
        }
      }
    });
  }

  it('a shut till: names no processor and says plainly that card payments are not open', () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    for (const kind of ['terms', 'privacy']) {
      const text = pageText(kind);
      for (const label of Object.values(PAYMENT_PROCESSOR_LABEL)) {
        expect(text, `${kind} must not name ${label}`).not.toContain(label);
      }
      expect(text, kind).toContain('Card payments are not open yet.');
    }
  });

  it('keeps the card-number and refund promises in every state', () => {
    for (const provider of ['', ...Object.keys(PAYMENT_PROCESSOR_LABEL)]) {
      vi.stubEnv('VITE_PAYMENT_PROVIDER', provider);
      expect(pageText('privacy'), provider).toContain('We do not see your full card number.');
      expect(pageText('terms'), provider).toContain('the gems from that payment are taken back');
    }
  });

  // The Terms send the reader to the shop for "the same thing". Both webhooks
  // leave a partial refund alone, and the shop says "fully refunded"; the
  // Terms must not promise a clawback the code does not make.
  it('says what the shop says about a refund', () => {
    const shop = source('src/components/Shop.jsx');
    expect(shop).toContain('If a payment is fully refunded or charged back');
    expect(pageText('terms')).toContain('If a payment is fully refunded or charged back');
  });

  it('has no processor written into it: the name comes from the provider table', () => {
    expect(withoutComments(source('src/components/LegalPage.jsx'))).not.toMatch(/stripe|ccbill/i);
  });
});

describe('the crash reports', () => {
  const productionWithSentry = () => {
    vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_SENTRY_DSN', DSN);
  };

  it('are named in plain words on a build that sends them, and say what Refuse covers', () => {
    productionWithSentry();
    const text = pageText('privacy');
    expect(text).toContain('a crash report can be sent to Sentry');
    // What is in one, and what is not.
    expect(text).toContain('the error message');
    expect(text).toContain('No name, email or account id is attached');
    expect(text).toContain('Sentry also sees your IP address and browser type');
    // The door, and Refuse: exactly what each covers.
    expect(text).toContain('Crash reports start only after the age gate has let you in');
    expect(text).toContain('a device that was turned away sends none');
    expect(text).toContain('They are not analytics, so refusing analytics does not turn them off.');
    expect(text).toContain('Refusing, or not having chosen yet, turns both off.');
  });

  it('promise only what the scrubber really does to a report', () => {
    productionWithSentry();
    const text = pageText('privacy');
    expect(text).toContain('In the page address and in the address of each request, anything after a ? or # is removed.');
    expect(text).toContain('No name, email or account id is attached, and email addresses and sign-in keys are taken out of the text');

    const report = scrubSentryEvent({
      request: { url: 'https://game.test/play?invite=abc#top', headers: { cookie: 'a=b' } },
      user: { id: 'u1', email: 'p@example.test', ip_address: '203.0.113.7' },
      message: 'login failed for p@example.test, token=abc123def456',
      breadcrumbs: [
        { category: 'fetch', data: { method: 'GET', url: 'https://api.test/rest/v1/saves?user_id=eq.7&select=*' } },
        { category: 'navigation', data: { from: '/lobby?room=9', to: '/play#top' } },
      ],
    });
    expect(report.request.url).toBe('https://game.test/play');
    expect(report.user).toBeUndefined();
    expect(report.message).toBe('login failed for [email], token=[redacted]');
    expect(report.breadcrumbs[0].data.url).toBe('https://api.test/rest/v1/saves');
    for (const address of [report.breadcrumbs[1].data.from, report.breadcrumbs[1].data.to]) {
      expect(address).not.toMatch(/[?#]/);
    }
  });

  it('say how often the speed measurements are taken from the rate the code uses', () => {
    productionWithSentry();
    expect(pageText('privacy')).toContain(`on about one visit in ${Math.round(1 / SENTRY_TRACES_SAMPLE_RATE)}.`);
  });

  it('are not mentioned on a build that sends none', () => {
    // A development or test build, and a production one with no DSN.
    expect(pageText('privacy')).not.toMatch(/sentry|crash report/i);
    vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_SENTRY_DSN', '');
    expect(pageText('privacy')).not.toMatch(/sentry|crash report/i);
  });

  it('are not a term of use: the Terms never mention them', () => {
    productionWithSentry();
    expect(pageText('terms')).not.toMatch(/sentry|crash report/i);
  });
});

// Settings' Download my data returns the sections every version of the
// server's export has: the email, the profile, the save, the gems and the
// payments. A newer export returns more, an older one no more than that, so
// the page promises the floor and names nothing that only the newer one
// returns.
describe('the data download', () => {
  const text = pageText('privacy');

  it('says what it is for and names the sections every version holds', () => {
    expect(text).toContain("download your account's data as one file, to keep for yourself");
    expect(text).toContain('The file includes your email, profile, saved game, gems and payments.');
  });

  it('promises no section only the newer export returns, and no completeness', () => {
    for (const word of ['pals', 'friends', 'followers', 'blocked', 'ladder', 'brawl', 'replays', 'invites', 'notifications', 'rewards', 'packs']) {
      expect(text.toLowerCase(), word).not.toContain(word);
    }
    expect(text).not.toMatch(/everything|all of your data|all the data|every table|all of it/i);
  });
});
