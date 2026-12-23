// The front page as a component: what is there before its drawn half arrives,
// when it does, and when it never does. What the words may claim is in
// landing/landing.test.js; what a phone sees of it is in e2e/public-meta.spec.js.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { LANDING } from '@/lib/publicCopy';
import { CLOSING, FIGHT } from './landing/copy';

const flags = vi.hoisted(() => ({ on: true }));
vi.mock('@/lib/featureFlags', () => ({
  flagEnabled: (key, fallback) => (key === 'public_landing' ? flags.on : fallback),
  loadFeatureFlags: async () => {},
}));

let host;
let root;
const mount = async (Component, props, ...children) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(createElement(Component, props, ...children)); });
};
// The drawn half comes through a real import: let it land inside act, then look.
const arrive = (check) => vi.waitFor(async () => {
  await act(async () => { await new Promise((next) => { setTimeout(next, 20); }); });
  check();
});
const button = (name) => [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent) === name);

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  flags.on = true;
  vi.resetModules();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  vi.doUnmock('./landing/LandingTour');
  vi.useRealTimers();
});

describe('the front page', () => {
  it('has the name, the line and the way in before anything else has loaded', async () => {
    vi.doMock('./landing/LandingTour', () => new Promise(() => {}));
    const { default: PublicLanding } = await import('./PublicLanding');
    const onEnter = vi.fn();
    await mount(PublicLanding, { onEnter });
    expect(host.querySelector('h1').textContent).toBe(LANDING.title);
    expect(host.textContent).toContain(LANDING.hook);
    expect(host.querySelector('[data-landing-scene]')).toBeNull();
    // Room is kept for the rest, so the legal links do not jump when it lands.
    expect(host.querySelector('main > div.min-h-screen')).not.toBeNull();
    await act(async () => button(LANDING.enter).click());
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  it('draws the fight, the steps and a second way in when they arrive', async () => {
    const { default: PublicLanding } = await import('./PublicLanding');
    const onEnter = vi.fn();
    await mount(PublicLanding, { onEnter });
    await arrive(() => expect(host.querySelector('[data-landing-scene]')).not.toBeNull());
    expect(host.querySelector('main > div.min-h-screen')).toBeNull();
    expect(host.querySelectorAll('h2')).toHaveLength(3);
    await act(async () => button(CLOSING.enter).click());
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  it('is still a front page when they never arrive', async () => {
    vi.useFakeTimers();
    const load = vi.fn(() => { throw new Error('gone'); });
    vi.doMock('./landing/LandingTour', load);
    const { default: PublicLanding } = await import('./PublicLanding');
    await mount(PublicLanding, { onEnter: vi.fn() });
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    vi.useRealTimers();
    await vi.waitFor(() => expect(host.querySelector('main > div.min-h-screen')).toBeNull());
    expect(button(LANDING.enter)).toBeTruthy();
    expect([...host.querySelectorAll('footer a')].map((a) => a.getAttribute('href'))).toEqual(['/terms', '/privacy']);
    expect(host.textContent).toContain(LANDING.detail);
  });

  it('has a button that stops the fight and starts it again', async () => {
    const { default: PublicLanding } = await import('./PublicLanding');
    await mount(PublicLanding, { onEnter: vi.fn() });
    await arrive(() => expect(button(FIGHT.pause)).toBeTruthy());
    const scene = host.querySelector('[data-landing-scene]');
    expect(scene.hasAttribute('data-paused')).toBe(false);
    await act(async () => button(FIGHT.pause).click());
    expect(scene.hasAttribute('data-paused')).toBe(true);
    await act(async () => button(FIGHT.play).click());
    expect(scene.hasAttribute('data-paused')).toBe(false);
  });
});

describe('stepping up to the door', () => {
  it('goes back to the top of the page first, from either button', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const { default: FrontOfHouse } = await import('./FrontOfHouse');
    await mount(FrontOfHouse, {}, 'BRUNO');
    await arrive(() => expect(button(CLOSING.enter)).toBeTruthy());
    expect(host.textContent).not.toContain('BRUNO');
    await act(async () => button(CLOSING.enter).click());
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    expect(host.textContent).toBe('BRUNO');
  });

  it('skips the page when the house has switched it off', async () => {
    flags.on = false;
    const { default: FrontOfHouse } = await import('./FrontOfHouse');
    await mount(FrontOfHouse, {}, 'BRUNO');
    expect(host.textContent).toBe('BRUNO');
  });
});
