import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React, { createElement, act, Component } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOOR_KEY, doorRecord } from '@/lib/door';
import { CONSENT_KEY, consentRecord } from '@/lib/consent';

// The gate in front of the game. TheDoor is stood in for by a stub with one
// button per thing the real door can say (TheDoor.test.jsx has the real one),
// so what is tested here is the gate: who it lets through, what it keeps, and
// what starts only once someone is in.

// How many times the door's chunk was fetched, and whether it should fail to.
const door = { imported: 0, fail: false };

let mounted = [];
let DoorGate;

// A fresh gate (and so a fresh door, which holds its own memory, and fresh
// analytics) per call, with the door's chunk stood in for by a stub that
// counts its own fetches. doMock rather than mock: the stub has to be built
// again after every reset, or a count of fetches would carry over.
const loadGate = async () => {
  vi.resetModules();
  door.imported = 0;
  vi.doMock('./TheDoor', () => {
    door.imported += 1;
    if (door.fail) throw new Error('the door chunk did not arrive');
    return {
      default: ({ state, onPass, onDecline, onOpened }) => React.createElement(
        'div',
        { 'data-testid': 'door', 'data-state': state },
        React.createElement('button', { onClick: onPass }, 'adult'),
        React.createElement('button', { onClick: onDecline }, 'minor'),
        React.createElement('button', { onClick: onOpened }, 'opened'),
      ),
    };
  });
  ({ default: DoorGate } = await import('./DoorGate'));
};
const render = (children = createElement('div', { 'data-testid': 'game' }, 'the game'), Wrap = null) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const gate = createElement(DoorGate, null, children);
  act(() => root.render(Wrap ? createElement(Wrap, null, gate) : gate));
  mounted.push({ host, root });
  return host;
};
// Lets the page settle: a tick for effects, then (when a door is being asked
// for) until its chunk has arrived and the boot screen standing in for it is
// gone. The chunk resolves through the module runner, which takes a variable
// number of ticks, so waiting a fixed one was flaky.
const flush = async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const host = mounted.at(-1)?.host;
  if (host) await vi.waitFor(() => expect(host.textContent).not.toContain('Loading'), { timeout: 3000 });
};
const press = (host, label) => act(() => {
  [...host.querySelectorAll('button')].find((b) => b.textContent === label).click();
});
const game = (host) => host.querySelector('[data-testid="game"]');
const theDoor = (host) => host.querySelector('[data-testid="door"]');
// The turning away is drawn by the gate itself (DoorDeclined), not by the door.
const turnedAway = (host) => host.querySelector('[role="status"]')?.textContent.startsWith('Sorry, this room is 18+.') === true
  && theDoor(host) === null;
const quiet = (ms = 30) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  localStorage.clear();
  door.fail = false;
  await loadGate();
});
afterEach(() => {
  for (const { host, root } of mounted) {
    act(() => root.unmount());
    host.remove();
  }
  mounted = [];
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock('./TheDoor');
  vi.doUnmock('@/utils/analytics');
  vi.doUnmock('@/lib/sentry');
  vi.doUnmock('@/lib/sentryClient.js');
  vi.doUnmock('posthog-js');
});

// The analytics module stood in for, to count when it is asked to start. The
// door asks for the start that waits for the page's boot to finish; the one
// that starts at once is for a press of "Allow", and the door never calls it.
const atOnce = vi.fn();
const withAnalytics = async () => {
  const start = vi.fn();
  atOnce.mockClear();
  vi.doMock('@/utils/analytics', () => ({ startPostHogAfterBoot: start, initializePostHog: atOnce }));
  await loadGate();
  return start;
};

// The crash reporter stood in for, to count when the door lets it start.
const withSentry = async () => {
  const init = vi.fn();
  vi.doMock('@/lib/sentry', () => ({ initializeSentry: init, captureSentry: vi.fn() }));
  await loadGate();
  return init;
};

describe('a device that has been let in', () => {
  beforeEach(() => localStorage.setItem(DOOR_KEY, doorRecord('pass', 0)));

  it('notes a day-two return for a device that already passed the door', async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const day = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    localStorage.setItem('terrible-teddies-first-visit', day);
    render();
    await flush();
    expect(localStorage.getItem('terrible-teddies-day2-pending')).toBe('1');
  });

  it('does not note a day-two return after analytics were refused', async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const day = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    localStorage.setItem('terrible-teddies-first-visit', day);
    localStorage.setItem(CONSENT_KEY, consentRecord('denied', 0));
    render();
    await flush();
    expect(localStorage.getItem('terrible-teddies-day2-pending')).toBeNull();
  });

  it('goes straight to the game, and never fetches the door', async () => {
    const host = render();
    await flush();
    expect(game(host)).not.toBeNull();
    expect(theDoor(host)).toBeNull();
    expect(document.documentElement.dataset.content).toBe('nsfw');
    // The door's chunk is not requested, not even to warm it: a returning
    // player must not pay for it.
    expect(door.imported).toBe(0);
  });

  it('renders the game and nothing else, as it was before the door', () => {
    const host = render();
    expect(host.innerHTML).toBe('<div data-testid="game">the game</div>');
  });

  it('asks for the analytics, once the page has settled', async () => {
    const start = await withAnalytics();
    render();
    await flush();
    expect(start).toHaveBeenCalledTimes(1);
    expect(atOnce).not.toHaveBeenCalled();
  });

  // Asked for before the first commit, so a crash while the game first
  // renders finds a start waiting to be brought forward (analytics.trackError)
  // and is reported. An effect never runs when a child throws on the first
  // render, so asking there would lose exactly that report.
  it('asks for the analytics before the first commit, so a boot crash is still reported', async () => {
    const init = await withAnalytics();
    const seen = [];
    class Catch extends Component {
      state = { failed: false };
      static getDerivedStateFromError() { return { failed: true }; }
      componentDidCatch() { seen.push(init.mock.calls.length); }
      render() { return this.state.failed ? createElement('p', null, 'crashed') : this.props.children; }
    }
    const Boom = () => { throw new Error('first render'); };
    const quietErrors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const host = render(createElement(Boom), Catch);
      expect(host.textContent).toBe('crashed');
    } finally {
      quietErrors.mockRestore();
    }
    // (React retries a throwing first render once, so the start may be asked
    // for twice; startPostHogAfterBoot waits once.)
    expect(init).toHaveBeenCalled();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeGreaterThan(0);
  });

  it('starts the crash reporting, once', async () => {
    const init = await withSentry();
    render();
    await flush();
    expect(init).toHaveBeenCalledTimes(1);
  });

  // The same order for the crash reporter: it is what hears of a boot crash.
  it('starts the crash reporting before the first commit, so a boot crash is still reported', async () => {
    const init = await withSentry();
    const seen = [];
    class Catch extends Component {
      state = { failed: false };
      static getDerivedStateFromError() { return { failed: true }; }
      componentDidCatch() { seen.push(init.mock.calls.length); }
      render() { return this.state.failed ? createElement('p', null, 'crashed') : this.props.children; }
    }
    const Boom = () => { throw new Error('first render'); };
    const quietErrors = vi.spyOn(console, 'error').mockImplementation(() => {});
    // React reports the throw to the window as well as to the boundary, and
    // jsdom prints what nobody handles: it is expected here.
    const swallow = (e) => e.preventDefault();
    window.addEventListener('error', swallow);
    try {
      const host = render(createElement(Boom), Catch);
      expect(host.textContent).toBe('crashed');
    } finally {
      window.removeEventListener('error', swallow);
      quietErrors.mockRestore();
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeGreaterThan(0);
  });
});

describe('a device with no answer', () => {
  it('sees the door and not the game, and the game is not even mounted', async () => {
    let mountedGame = 0;
    const Game = () => { mountedGame += 1; return createElement('div', { 'data-testid': 'game' }); };
    const host = render(createElement(Game));
    await flush();
    expect(theDoor(host).getAttribute('data-state')).toBe('ask');
    expect(game(host)).toBeNull();
    expect(mountedGame).toBe(0);
    expect(document.documentElement.dataset.content).toBe('sfw');
  });

  it('starts nothing that sends: no analytics', async () => {
    const init = await withAnalytics();
    const host = render();
    await flush();
    expect(theDoor(host)).not.toBeNull();
    expect(init).not.toHaveBeenCalled();
  });

  it('starts nothing that sends: no crash reporting', async () => {
    const init = await withSentry();
    const host = render();
    await flush();
    expect(theDoor(host)).not.toBeNull();
    expect(init).not.toHaveBeenCalled();
  });

  it('shows the boot screen while the door\'s chunk arrives', async () => {
    const host = render();
    // Synchronously after the first render, before the chunk has resolved.
    expect(host.textContent).toContain('Loading');
    expect(theDoor(host)).toBeNull();
    // And let the import in flight land before the test ends: left running,
    // it outlived this test's mock and loaded the real door into the next
    // one, which timed out on a loaded machine.
    await flush();
  });

  // The front page fetches the door while the player reads it (PublicLanding).
  // React.lazy is a tick behind even for a chunk already here, and that tick
  // was a loading screen between the button and the door.
  it('is drawn at once when the front page has already fetched it', async () => {
    const { warmTheDoor } = await import('./DoorGate');
    await warmTheDoor();
    const host = render();
    expect(host.textContent).not.toContain('Loading');
    expect(theDoor(host).getAttribute('data-state')).toBe('ask');
    press(host, 'adult');
    expect(theDoor(host).getAttribute('data-state')).toBe('opening');
  });

  it('warms the door and its art together', async () => {
    const images = [];
    vi.stubGlobal('Image', class { constructor() { images.push(this); } });
    render();
    await flush();
    await vi.waitFor(() => expect(door.imported).toBeGreaterThan(0), { timeout: 5000 });
    expect(images, 'card art stays unloaded until a pass').toEqual([]);
  });

  describe('that is let in', () => {
    it('hears the door open, then the game, and keeps the pass', async () => {
      const host = render();
      await flush();
      press(host, 'adult');
      // The pass is on the device from the moment it is given...
      expect(JSON.parse(localStorage.getItem(DOOR_KEY))).toMatchObject({ v: 1, state: 'pass' });
      // ...the door stays up while it swings, and the game is not mounted yet.
      expect(theDoor(host).getAttribute('data-state')).toBe('opening');
      expect(game(host)).toBeNull();
      press(host, 'opened');
      expect(game(host)).not.toBeNull();
      expect(theDoor(host)).toBeNull();
    });

    it('records the first visit day on a pass, before any cookie choice', async () => {
      localStorage.removeItem('terrible-teddies-funnel-door');
      const host = render();
      await flush();
      press(host, 'adult');
      expect(localStorage.getItem('terrible-teddies-funnel-door')).toBe('1');
      expect(localStorage.getItem('terrible-teddies-first-visit')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(localStorage.getItem(CONSENT_KEY)).toBeNull();
    });

    it('keeps an earlier first visit day when the door is passed again', async () => {
      localStorage.setItem('terrible-teddies-first-visit', '2026-12-30');
      const host = render();
      await flush();
      press(host, 'adult');
      expect(localStorage.getItem('terrible-teddies-first-visit')).toBe('2026-12-30');
    });

    it('asks for the analytics once the pass is in, and not before', async () => {
      const start = await withAnalytics();
      const host = render();
      await flush();
      expect(start).not.toHaveBeenCalled();
      press(host, 'adult');
      expect(start).toHaveBeenCalledTimes(1);
      press(host, 'opened');
      expect(start).toHaveBeenCalledTimes(1);
      expect(atOnce).not.toHaveBeenCalled();
    });

    it('starts the crash reporting once the pass is in, and not before', async () => {
      const init = await withSentry();
      const host = render();
      await flush();
      expect(init).not.toHaveBeenCalled();
      press(host, 'adult');
      expect(init).toHaveBeenCalledTimes(1);
      press(host, 'opened');
      expect(init).toHaveBeenCalledTimes(1);
    });

    it('is not asked again by a new page', async () => {
      const host = render();
      await flush();
      press(host, 'adult');
      press(host, 'opened');
      await loadGate();
      const again = render();
      await flush();
      expect(game(again)).not.toBeNull();
      expect(theDoor(again)).toBeNull();
    });
  });

  describe('that is turned away', () => {
    it('never sees the game, and keeps the decline', async () => {
      const host = render();
      await flush();
      press(host, 'minor');
      expect(turnedAway(host)).toBe(true);
      expect(game(host)).toBeNull();
      expect(JSON.parse(localStorage.getItem(DOOR_KEY))).toMatchObject({ v: 1, state: 'declined' });
      expect(localStorage.getItem('terrible-teddies-first-visit')).toBeNull();
    });

    it('never starts the analytics', async () => {
      const init = await withAnalytics();
      const host = render();
      await flush();
      press(host, 'minor');
      await flush();
      expect(init).not.toHaveBeenCalled();
    });

    it('never starts the crash reporting, on the page or on a new one', async () => {
      const init = await withSentry();
      const host = render();
      await flush();
      press(host, 'minor');
      await flush();
      expect(init).not.toHaveBeenCalled();
      const again = render();
      await flush();
      expect(turnedAway(again)).toBe(true);
      expect(init).not.toHaveBeenCalled();
    });

    // Reload, a new tab, a deep link: all of them are a new page over the
    // same storage.
    it('is turned away again by a new page, with no game and no analytics', async () => {
      const first = render();
      await flush();
      press(first, 'minor');
      const init = await withAnalytics();
      const again = render();
      await flush();
      expect(turnedAway(again)).toBe(true);
      expect(game(again)).toBeNull();
      expect(init).not.toHaveBeenCalled();
    });

    it('is told so by the gate itself: the door\'s chunk is never fetched', async () => {
      localStorage.setItem(DOOR_KEY, doorRecord('declined', 1));
      const host = render();
      await flush();
      expect(turnedAway(host)).toBe(true);
      expect(door.imported).toBe(0);
    });

    it('does not fetch the art for a device that will never see it', async () => {
      localStorage.setItem(DOOR_KEY, doorRecord('declined', 1));
      const images = [];
      vi.stubGlobal('Image', class { constructor() { images.push(this); } });
      render();
      await flush();
      expect(images).toHaveLength(0);
    });
  });

  // Two tabs can both be showing the door.
  describe('with a second tab', () => {
    it('turns this one away too when the other declines', async () => {
      const host = render();
      await flush();
      expect(theDoor(host).getAttribute('data-state')).toBe('ask');
      localStorage.setItem(DOOR_KEY, doorRecord('declined', 5));
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: DOOR_KEY })); });
      expect(turnedAway(host)).toBe(true);
    });

    it('ignores another key, and a pass elsewhere', async () => {
      const host = render();
      await flush();
      localStorage.setItem('terrible-teddies-storage', '{}');
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'terrible-teddies-storage' })); });
      localStorage.setItem(DOOR_KEY, doorRecord('pass', 5));
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: DOOR_KEY })); });
      expect(theDoor(host).getAttribute('data-state')).toBe('ask');
    });

    // An empty storage is no answer: the event for a cleared one changes
    // nothing, because the gate only ever tightens.
    it('does nothing when storage is cleared', async () => {
      const host = render();
      await flush();
      localStorage.clear();
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key: null })); });
      expect(theDoor(host).getAttribute('data-state')).toBe('ask');
    });

    // The one that matters: the pass here must never undo a decline there.
    it('does not let this one\'s pass undo the other\'s decline', async () => {
      const init = await withAnalytics();
      const host = render();
      await flush();
      // The other tab declines; this tab has not heard (no storage event).
      localStorage.setItem(DOOR_KEY, doorRecord('declined', 5));
      press(host, 'adult');
      expect(turnedAway(host)).toBe(true);
      expect(game(host)).toBeNull();
      expect(JSON.parse(localStorage.getItem(DOOR_KEY))).toMatchObject({ state: 'declined', at: 5 });
      expect(init).not.toHaveBeenCalled();
    });

    it('does not start the crash reporting for a pass the other tab has overruled', async () => {
      const init = await withSentry();
      const host = render();
      await flush();
      localStorage.setItem(DOOR_KEY, doorRecord('declined', 5));
      press(host, 'adult');
      expect(turnedAway(host)).toBe(true);
      expect(init).not.toHaveBeenCalled();
    });

    it('stops listening once the door is answered', async () => {
      const remove = vi.spyOn(window, 'removeEventListener');
      const host = render();
      await flush();
      press(host, 'adult');
      expect(remove.mock.calls.some(([type]) => type === 'storage')).toBe(true);
    });
  });

  describe('with storage blocked', () => {
    const block = () => {
      const refuse = () => { throw new DOMException('denied', 'SecurityError'); };
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
    };

    it('asks, and lets a pass through for the session', async () => {
      block();
      await loadGate();
      const host = render();
      await flush();
      expect(theDoor(host).getAttribute('data-state')).toBe('ask');
      press(host, 'adult');
      press(host, 'opened');
      expect(game(host)).not.toBeNull();
    });

    it('holds a decline for the session, past a remount of the gate', async () => {
      block();
      await loadGate();
      const host = render();
      await flush();
      press(host, 'minor');
      expect(turnedAway(host)).toBe(true);
      // The page's door remembers it: a remount of the gate (the crash
      // screen's Try Again) does not ask again.
      act(() => { mounted.pop().root.unmount(); });
      host.remove();
      const again = render();
      await flush();
      expect(turnedAway(again)).toBe(true);
    });
  });
});

// A door that cannot load is not a way in. App's lazy screens sit inside a
// DialogErrorBoundary, which turns a failed chunk into a notice that can be
// dismissed and the game goes on; here that would be a pass without an
// answer, so the failure goes to the error screen, which has none.
describe('a door that will not load', () => {
  class Catcher extends Component {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() { return this.state.failed ? createElement('p', { 'data-testid': 'crash' }, 'crash screen') : this.props.children; }
  }

  it('does not let the game start', async () => {
    // React reports the throw to the window as well as to the boundary: both
    // are expected here, and neither should print.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const swallow = (e) => e.preventDefault();
    window.addEventListener('error', swallow);
    door.fail = true;
    await loadGate();
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    mounted.push({ host, root });
    await act(async () => {
      root.render(createElement(Catcher, null, createElement(DoorGate, null, createElement('div', { 'data-testid': 'game' }))));
    });
    await flush();
    window.removeEventListener('error', swallow);
    expect(host.querySelector('[data-testid="crash"]')).not.toBeNull();
    expect(game(host)).toBeNull();
  });

  it('is not wrapped in anything that can dismiss it (source check)', () => {
    const source = readFileSync(join(process.cwd(), 'src/components/DoorGate.jsx'), 'utf8')
      .replace(/\/\/[^\n]*/g, '');
    expect(source).not.toMatch(/DialogErrorBoundary/);
  });
});

// The real analytics module, with only the SDK itself stood in for: what is
// raised at the door is held in memory, and sent only if the door lets the
// player in. (posthog-js is imported by analytics.js only once a key is set
// and a start runs, so a decline never even loads it.)
describe('the analytics, for real', () => {
  const withKey = async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test_key');
    const posthog = { init: vi.fn(), capture: vi.fn(), identify: vi.fn(), reset: vi.fn(), opt_out_capturing: vi.fn() };
    const sdkLoaded = vi.fn();
    vi.doMock('posthog-js', () => { sdkLoaded(); return { default: posthog }; });
    await loadGate();
    const { trackEvent } = await import('@/utils/analytics');
    return { posthog, sdkLoaded, trackEvent };
  };

  it('holds a pass until analytics are allowed, then sends what was raised at the door', async () => {
    const { posthog, trackEvent } = await withKey();
    const host = render();
    await flush();
    // Raised before anyone is let in: held in memory, nothing sent.
    trackEvent('raised_at_the_door');
    await quiet();
    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();

    press(host, 'adult');
    await quiet();
    // The door is not a yes to cookies. The SDK stays unloaded.
    expect(posthog.init).not.toHaveBeenCalled();

    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 1));
    const { initializePostHog } = await import('@/utils/analytics');
    await initializePostHog();
    await vi.waitFor(() => expect(posthog.init).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(posthog.init.mock.calls[0][0]).toBe('phc_test_key');
    await vi.waitFor(() => expect(posthog.capture).toHaveBeenCalledWith('raised_at_the_door', {}), { timeout: 5000 });
  });

  it('never starts for a decline, never loads the SDK, and never sends what was held', async () => {
    const { posthog, sdkLoaded, trackEvent } = await withKey();
    const host = render();
    await flush();
    trackEvent('raised_at_the_door');
    press(host, 'minor');
    await quiet();
    // ...and a new page, still declined.
    const again = render();
    await flush();
    await quiet();
    expect(turnedAway(again)).toBe(true);
    expect(sdkLoaded).not.toHaveBeenCalled();
    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
  });

  // The game's own chunks come first for a returning player. The cookie
  // notice is mounted for real: it asks for a start of its own as it mounts
  // over a stored "Allow", and must not bring the download forward either.
  describe('for a returning player who already allowed analytics', () => {
    let unloadPage = () => {};
    const comeBack = async (game) => {
      const page = await withKey();
      const { default: analytics, dropQueuedAnalytics } = await import('@/utils/analytics');
      unloadPage = dropQueuedAnalytics;
      const { default: ConsentNotice } = await import('./ConsentNotice');
      localStorage.setItem(DOOR_KEY, doorRecord('pass', 0));
      localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
      render(createElement(React.StrictMode, null, createElement(ConsentNotice), game));
      return { ...page, analytics };
    };
    afterEach(() => unloadPage());

    it('leaves the SDK alone while the game loads, then starts it', async () => {
      const { posthog, sdkLoaded } = await comeBack();
      await quiet(300);
      expect(sdkLoaded).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(posthog.init).toHaveBeenCalledTimes(1), { timeout: 6000 });
    }, 10_000);

    it('starts at once for a crash report', async () => {
      const { posthog, analytics } = await comeBack();
      analytics.trackError(new Error('render crash'), 'react-error-boundary', true);
      await vi.waitFor(() => expect(posthog.capture).toHaveBeenCalledWith(
        'exception',
        expect.objectContaining({ context: 'react-error-boundary', fatal: true }),
      ), { timeout: 1500 });
      expect(posthog.init).toHaveBeenCalledTimes(1);
    });
  });
});

// The crash reporter for real, behind the real crash screen: only the SDK
// chunk is stood in for, so what is counted is what would be downloaded and
// what would be sent. The crash screen sits outside the door (main.jsx:
// ErrorBoundary > DoorGate), so a crash on a device the door has not let in
// reaches captureSentry like any other; it must find the reporter closed.
describe('the crash reporting, for real', () => {
  const DSN = 'https://0123abcd@o1.ingest.us.sentry.io/42';
  const DEFAULTS = [{ name: 'Breadcrumbs' }, { name: 'BrowserSession' }];

  // The SDK chunk stood in for, counting what it is asked to do, and the real
  // crash screen loaded into the same fresh module graph as the gate.
  const withSdk = async () => {
    vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_SENTRY_DSN', DSN);
    const sdk = { downloaded: 0, init: vi.fn(), captureException: vi.fn() };
    vi.doMock('@/lib/sentryClient.js', () => {
      sdk.downloaded += 1;
      return {
        init: sdk.init,
        captureException: sdk.captureException,
        captureMessage: () => {},
        withScope: (fn) => fn({ setTag() {}, setLevel() {} }),
        browserTracingIntegration: () => ({ name: 'BrowserTracing' }),
        scrubSentryEvent: (e) => e,
        scrubSentrySpan: (s) => s,
        scrubSentryMetric: (m) => m,
        scrubCrumb: (c) => c,
      };
    });
    await loadGate();
    const { default: ErrorBoundary } = await import('./ErrorBoundary');
    return { sdk, ErrorBoundary };
  };

  // Mounted as given: render() above puts every tree inside a gate, and these
  // tests are about what the gate sits inside.
  const mount = (element) => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(element));
    mounted.push({ host, root });
    return host;
  };

  // React reports a throw to the window as well as to the boundary, and the
  // boundary logs it: both are expected here, and neither should print.
  let release;
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const swallow = (e) => e.preventDefault();
    window.addEventListener('error', swallow);
    release = () => window.removeEventListener('error', swallow);
  });
  afterEach(() => release());

  const Boom = () => { throw new Error('render crash'); };
  const crashScreen = (host) => host.textContent.includes('We dropped a tray.');
  const gameDiv = createElement('div', { 'data-testid': 'game' }, 'the game');
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 100)); });

  // A returning player who pressed Refuse: Sentry starts, as an error
  // reporter only. The pass is the door's, and analytics are the notice's.
  it('starts for a pass whose analytics were refused, as an error reporter only', async () => {
    const { sdk } = await withSdk();
    localStorage.setItem(DOOR_KEY, doorRecord('pass', 0));
    localStorage.setItem(CONSENT_KEY, consentRecord('denied', 0));
    const host = render();
    await flush();
    await vi.waitFor(() => expect(sdk.init).toHaveBeenCalledTimes(1));
    expect(game(host)).not.toBeNull();
    const opts = sdk.init.mock.calls[0][0];
    expect(opts.tracesSampler).toBeUndefined();
    expect(opts.tracesSampleRate).toBeUndefined();
    expect(opts.integrations(DEFAULTS)).toEqual([{ name: 'Breadcrumbs' }]);
  });

  it('starts with the speed measurements for a pass whose analytics were allowed', async () => {
    const { sdk } = await withSdk();
    localStorage.setItem(DOOR_KEY, doorRecord('pass', 0));
    localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
    render();
    await flush();
    await vi.waitFor(() => expect(sdk.init).toHaveBeenCalledTimes(1));
    const opts = sdk.init.mock.calls[0][0];
    expect(opts.tracesSampler()).toBe(0.05);
    expect(opts.integrations(DEFAULTS)).toEqual([...DEFAULTS, { name: 'BrowserTracing' }]);
  });

  // The two controls: a device that was let in reports its crash, whichever
  // way it was let in. Without them the three "says nothing" tests below
  // would pass for a reporter that never reports at all.
  it('reports a render crash for a returning player', async () => {
    const { sdk, ErrorBoundary } = await withSdk();
    localStorage.setItem(DOOR_KEY, doorRecord('pass', 0));
    const host = mount(createElement(ErrorBoundary, null, createElement(DoorGate, null, createElement(Boom))));
    await flush();
    expect(crashScreen(host)).toBe(true);
    await vi.waitFor(() => expect(sdk.captureException).toHaveBeenCalledTimes(1));
    expect(sdk.captureException.mock.calls[0][0].message).toBe('render crash');
    expect(sdk.captureException.mock.calls[0][1]).toEqual({ tags: { context: 'react-error-boundary' } });
  });

  it('reports a crash in the game after a first pass', async () => {
    const { sdk, ErrorBoundary } = await withSdk();
    const Game = () => {
      const [crash, setCrash] = React.useState(false);
      if (crash) throw new Error('crash after the door');
      return createElement('button', { 'data-testid': 'game', onClick: () => setCrash(true) }, 'crash');
    };
    const host = mount(createElement(ErrorBoundary, null, createElement(DoorGate, null, createElement(Game))));
    await flush();
    press(host, 'adult');
    press(host, 'opened');
    await vi.waitFor(() => expect(sdk.init).toHaveBeenCalledTimes(1));
    act(() => { game(host).click(); });
    expect(crashScreen(host)).toBe(true);
    await vi.waitFor(() => expect(sdk.captureException).toHaveBeenCalledTimes(1));
    expect(sdk.captureException.mock.calls[0][0].message).toBe('crash after the door');
  });

  // The door's own chunk fails for a device that has not answered: the crash
  // screen is up, and there is nothing to report to anyone.
  it('says nothing, and downloads nothing, when the door cannot load for a device with no answer', async () => {
    door.fail = true;
    const { sdk, ErrorBoundary } = await withSdk();
    const host = mount(createElement(ErrorBoundary, null, createElement(DoorGate, null, gameDiv)));
    await settle();
    expect(crashScreen(host)).toBe(true);
    expect(game(host)).toBeNull();
    expect(sdk.downloaded).toBe(0);
    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.captureException).not.toHaveBeenCalled();
  });

  // OfflineNotice and FrontOfHouse sit between the crash screen and the gate
  // in main.jsx: anything there that throws takes the same path.
  it('says nothing, and downloads nothing, for a crash on a device the door turned away', async () => {
    const { sdk, ErrorBoundary } = await withSdk();
    localStorage.setItem(DOOR_KEY, doorRecord('declined', 1));
    const host = mount(createElement(ErrorBoundary, null, createElement(Boom), createElement(DoorGate, null, gameDiv)));
    await settle();
    expect(crashScreen(host)).toBe(true);
    expect(sdk.downloaded).toBe(0);
    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.captureException).not.toHaveBeenCalled();
  });

  it('says nothing, and downloads nothing, for a crash beside a door that is still asking', async () => {
    const { sdk, ErrorBoundary } = await withSdk();
    const host = mount(createElement(ErrorBoundary, null, createElement(Boom), createElement(DoorGate, null, gameDiv)));
    await settle();
    expect(crashScreen(host)).toBe(true);
    expect(sdk.downloaded).toBe(0);
    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.captureException).not.toHaveBeenCalled();
  });
});
