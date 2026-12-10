import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'framer-motion';
import PatreonLink from './PatreonLink';
import Settings from './Settings';
import { PATREON_COPY, PATREON_SURFACES, patreonHref } from '@/lib/patreon';
import { CONSENT_KEY, consentRecord } from '@/lib/consent';
import { FOCUS_OUTLINE } from '@/lib/focus';
import analytics from '@/utils/analytics';

// The real productEvents, so a click is followed all the way to the pipe:
// what reaches it is the allowlisted event and its surface, and nothing else.
vi.mock('@/utils/analytics', () => ({
  default: { trackEvent: vi.fn(), trackShopView: vi.fn() },
}));

let host;
let root;
const mount = (element) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  MotionGlobalConfig.skipAnimations = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(element));
  return host;
};

// What the browser would do with the click, read after every handler has
// run: was its default (opening the page) left alone? The default is then
// stopped here, since jsdom cannot open a tab.
const defaults = [];
const onDocumentClick = (e) => {
  defaults.push(e.defaultPrevented);
  e.preventDefault();
};

const allowCounting = () => {
  vi.stubEnv('VITE_PRODUCT_ANALYTICS', '1');
  localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.removeEventListener('click', onDocumentClick);
  defaults.length = 0;
  MotionGlobalConfig.skipAnimations = false;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  localStorage.removeItem(CONSENT_KEY);
  analytics.trackEvent.mockReset();
});

describe('the Patreon link', () => {
  it('is a real link out of the game, in glass, named for what it is and where it goes', () => {
    for (const surface of PATREON_SURFACES) {
      const link = mount(<PatreonLink surface={surface} />).querySelector('a');
      expect(link.getAttribute('href')).toBe(patreonHref(surface));
      expect(link.getAttribute('target')).toBe('_blank');
      // The referrer's origin still goes with it: noopener, never noreferrer.
      expect(link.getAttribute('rel')).toBe('noopener');
      expect(link.dataset.patreonLink).toBe(surface);
      // A link, so no role, and its own tab stop.
      expect(link.hasAttribute('role')).toBe(false);
      expect(link.hasAttribute('tabindex')).toBe(false);
      const classes = link.className.split(/\s+/);
      expect(classes).toContain('btn-glass');
      expect(classes).not.toContain('btn-brass');
      expect(classes).toContain('min-h-11');
      for (const focus of FOCUS_OUTLINE.split(' ')) expect(classes).toContain(focus);
      // The arrow is decoration. The name says what it is and that it leaves
      // the game, and starts with the words on the link (WCAG 2.5.3).
      const icon = link.querySelector('svg');
      expect(icon.getAttribute('aria-hidden')).toBe('true');
      expect(link.textContent).toBe(PATREON_COPY.link);
      expect(link.getAttribute('aria-label')).toBe(`${PATREON_COPY.link}, ${PATREON_COPY.newTab}`);
      expect(link.getAttribute('aria-label').startsWith(link.textContent)).toBe(true);
      act(() => root.unmount());
      host.remove();
    }
  });

  it('counts the open once the click is done, and never holds the click up', () => {
    vi.useFakeTimers();
    allowCounting();
    document.addEventListener('click', onDocumentClick);
    for (const surface of PATREON_SURFACES) {
      analytics.trackEvent.mockClear();
      const link = mount(<PatreonLink surface={surface} />).querySelector('a');
      act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
      expect(defaults.at(-1), 'the click was held up').toBe(false);
      // Nothing is counted while the browser is still handling the click.
      expect(analytics.trackEvent).not.toHaveBeenCalled();
      act(() => vi.runAllTimers());
      // The event and its surface, and no funnel step beside it.
      expect(analytics.trackEvent.mock.calls).toEqual([['patreon_open', { surface }]]);
      act(() => root.unmount());
      host.remove();
    }
  });

  it('opens whatever the analytics pipe does, and counts nothing without consent', () => {
    vi.useFakeTimers();
    allowCounting();
    document.addEventListener('click', onDocumentClick);
    analytics.trackEvent.mockImplementation(() => { throw new TypeError('not a function'); });
    const link = mount(<PatreonLink surface="shop" />).querySelector('a');
    act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
    expect(defaults.at(-1)).toBe(false);
    expect(() => act(() => vi.runAllTimers())).not.toThrow();
    expect(analytics.trackEvent).toHaveBeenCalledTimes(1);

    analytics.trackEvent.mockReset();
    localStorage.removeItem(CONSENT_KEY);
    act(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
    act(() => vi.runAllTimers());
    expect(defaults.at(-1)).toBe(false);
    expect(analytics.trackEvent).not.toHaveBeenCalled();
  });

  // A middle click opens the page in a tab too, without a click event; a right
  // click opens a menu, not the page.
  it('counts a middle click, and not a right click', () => {
    vi.useFakeTimers();
    allowCounting();
    const link = mount(<PatreonLink surface="settings" />).querySelector('a');
    act(() => link.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 2 })));
    act(() => vi.runAllTimers());
    expect(analytics.trackEvent).not.toHaveBeenCalled();
    act(() => link.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })));
    act(() => vi.runAllTimers());
    expect(analytics.trackEvent.mock.calls).toEqual([['patreon_open', { surface: 'settings' }]]);
  });

  // Chrome follows a focused link on every auto-repeat of a held Enter: one
  // second's hold would open a stack of tabs, each counted.
  it('opens once for a held Enter', () => {
    const link = mount(<PatreonLink surface="shop" />).querySelector('a');
    const press = (repeat) => {
      const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat });
      act(() => link.dispatchEvent(e));
      return e.defaultPrevented;
    };
    expect(press(false)).toBe(false);
    expect(press(true)).toBe(true);
  });
});

// The Shop's half (only inside the closed till, gone once a provider is set)
// is pinned in Shop.test.js, beside the rest of the closed till.
describe('the Patreon link in Settings', () => {
  const settingsLinks = () => [...host.querySelectorAll('a[href^="https://www.patreon.com/"]')];
  const sectionOf = (heading) => [...host.querySelectorAll('section')]
    .find((s) => s.querySelector(':scope > h3')?.textContent === heading);

  it('is always there, tagged settings, after the game\'s settings and before the account', () => {
    for (const provider of ['', 'stripe', 'ccbill']) {
      vi.stubEnv('VITE_PAYMENT_PROVIDER', provider);
      mount(<Settings onClose={() => {}} />);
      const links = settingsLinks();
      expect(links, `with the till ${provider || 'closed'}`).toHaveLength(1);
      expect(links[0].getAttribute('href')).toBe(patreonHref('settings'));
      const section = sectionOf(PATREON_COPY.settingsHeading);
      expect(section.contains(links[0])).toBe(true);
      expect(section.querySelector('[data-patreon-facts]').textContent).toBe(PATREON_COPY.facts);
      const headings = [...host.querySelectorAll('h3')].map((h) => h.textContent);
      expect(headings.indexOf(PATREON_COPY.settingsHeading)).toBe(headings.indexOf('House rules') + 1);
      expect(headings.indexOf('Account')).toBe(headings.indexOf(PATREON_COPY.settingsHeading) + 1);
      act(() => root.unmount());
      host.remove();
    }
  });

  it('is never in the Danger Zone, armed or not', () => {
    mount(<Settings onClose={() => {}} />);
    const danger = () => sectionOf('Danger Zone');
    expect(danger().querySelector('a')).toBeNull();
    const reset = [...danger().querySelectorAll('button')].find((b) => b.textContent.includes('Reset All Progress'));
    act(() => reset.click());
    expect(danger().querySelector('a')).toBeNull();
    expect(settingsLinks()).toHaveLength(1);
  });
});
