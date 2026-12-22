import { vi } from 'vitest';
import { CONSENT_KEY, consentRecord } from '@/lib/consent';

// When the SDK is fetched. The door's own start (startPostHogAfterBoot) waits
// for the page to finish its boot, because a returning player's first seconds
// are the game's own downloads; a crash report and a press of "Allow" do not
// wait. The clock, the load event and the idle callback are all driven by
// hand here, and only the SDK is stood in for.
const choose = (choice) => {
  localStorage.setItem(CONSENT_KEY, consentRecord(choice, 0));
  // jsdom sends the storage event on a timer of its own, which is not ours.
  if (vi.isFakeTimers()) vi.advanceTimersByTime(0);
};
const allow = () => choose('granted');
const refuse = () => choose('denied');

// The page's idle moments: what asked for one, and with what timeout.
let idle = [];
const goIdle = () => { for (const { run } of idle.splice(0)) run({ didTimeout: false, timeRemaining: () => 40 }); };
const cancelIdle = vi.fn((id) => { idle = idle.filter((asked) => asked.id !== id); });
const withIdleCallback = () => {
  let next = 0;
  window.requestIdleCallback = (run, options) => { next += 1; idle.push({ id: next, run, options }); return next; };
  window.cancelIdleCallback = cancelIdle;
};
const readyState = (value) => Object.defineProperty(document, 'readyState', { value, configurable: true });
const pageLoads = () => { readyState('complete'); window.dispatchEvent(new Event('load')); };

let listening;
let leavePage;
const fresh = async (initImpl = () => {}) => {
  vi.resetModules();
  const fetched = vi.fn();
  const init = vi.fn(initImpl);
  const capture = vi.fn();
  vi.doMock('posthog-js', () => {
    fetched();
    return { default: { init, capture, identify: vi.fn(), reset: vi.fn() } };
  });
  const mod = await import('./analytics');
  leavePage = mod.dropQueuedAnalytics;
  // Counted from here: what this page's start itself sets and listens for.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  listening = 0;
  const { addEventListener, removeEventListener } = window;
  vi.spyOn(window, 'addEventListener').mockImplementation(function add(type, ...rest) {
    if (type === 'load') listening += 1;
    return addEventListener.call(this, type, ...rest);
  });
  vi.spyOn(window, 'removeEventListener').mockImplementation(function remove(type, ...rest) {
    if (type === 'load') listening -= 1;
    return removeEventListener.call(this, type, ...rest);
  });
  return { ...mod, analytics: mod.default, fetched, init, capture, sent: () => capture.mock.calls.map(([name]) => name) };
};
// Long enough for the chunk to arrive if it was asked for.
const settled = () => vi.dynamicImportSettled();
const nothingLeftWaiting = () => {
  expect(vi.getTimerCount()).toBe(0);
  expect(idle).toEqual([]);
  // (Below 0 is a removal of a listener that had already gone.)
  expect(listening).toBeLessThanOrEqual(0);
};

beforeEach(() => {
  localStorage.clear();
  allow();
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test_key');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  idle = [];
  cancelIdle.mockClear();
  withIdleCallback();
  readyState('interactive');
});

afterEach(() => {
  // A start still waiting would hear the next test's load event.
  leavePage();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.doUnmock('posthog-js');
  delete window.requestIdleCallback;
  delete window.cancelIdleCallback;
  delete document.readyState;
});

describe('the door\'s own start', () => {
  it('waits for the load event, a pause for the game\'s own chunks, and then an idle moment', async () => {
    const { startPostHogAfterBoot, fetched, init } = await fresh();
    startPostHogAfterBoot();
    await vi.advanceTimersByTimeAsync(1000);
    expect(idle).toEqual([]);

    pageLoads();
    await vi.advanceTimersByTimeAsync(1999);
    expect(idle).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(idle).toHaveLength(1);
    // The browser runs it by then even if the page is never idle.
    expect(idle[0].options).toEqual({ timeout: 2000 });
    await settled();
    expect(fetched).not.toHaveBeenCalled();

    goIdle();
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
    nothingLeftWaiting();
  });

  it('counts from now when the load event has already been', async () => {
    readyState('complete');
    const { startPostHogAfterBoot, init } = await fresh();
    startPostHogAfterBoot();
    await vi.advanceTimersByTimeAsync(2000);
    goIdle();
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
    nothingLeftWaiting();
  });

  it('starts on the timer alone where there is no requestIdleCallback (Safari)', async () => {
    delete window.requestIdleCallback;
    delete window.cancelIdleCallback;
    const { startPostHogAfterBoot, fetched, init } = await fresh();
    startPostHogAfterBoot();
    pageLoads();
    await vi.advanceTimersByTimeAsync(1999);
    await settled();
    expect(fetched).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
    nothingLeftWaiting();
  });

  it.each([
    ['whose load event never comes', () => {}],
    ['that is never idle', pageLoads],
  ])('starts within six seconds on a page %s, and once', async (_page, then) => {
    const { startPostHogAfterBoot, fetched, init } = await fresh();
    startPostHogAfterBoot();
    then();
    await vi.advanceTimersByTimeAsync(5999);
    await settled();
    expect(fetched).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
    nothingLeftWaiting();

    // The load event and the idle moment, arriving after all.
    pageLoads();
    await vi.advanceTimersByTimeAsync(10_000);
    goIdle();
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
  });

  // StrictMode renders the door twice, and React retries a first render that
  // throws.
  it('waits once however often it is asked', async () => {
    const { startPostHogAfterBoot, init } = await fresh();
    startPostHogAfterBoot();
    startPostHogAfterBoot();
    expect(vi.getTimerCount()).toBe(1);
    expect(listening).toBe(1);
    pageLoads();
    await vi.advanceTimersByTimeAsync(2000);
    expect(idle).toHaveLength(1);
    goIdle();
    startPostHogAfterBoot();
    await settled();
    startPostHogAfterBoot();
    await vi.advanceTimersByTimeAsync(10_000);
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
    nothingLeftWaiting();
  });

  it('waits for nothing without a key', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', '');
    const { startPostHogAfterBoot, analytics, fetched } = await fresh();
    startPostHogAfterBoot();
    expect(listening).toBe(0);
    nothingLeftWaiting();
    analytics.trackError(new Error('boom'), 'boot');
    await settled();
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('what is raised while it waits', () => {
  it('is held, in order, and does not bring the download forward', async () => {
    const { startPostHogAfterBoot, analytics, trackEvent, fetched, sent } = await fresh();
    startPostHogAfterBoot();
    trackEvent('first');
    analytics.syncIdentity(null);
    analytics.trackShopView('gems');
    pageLoads();
    await vi.advanceTimersByTimeAsync(2000);
    trackEvent('last');
    await settled();
    expect(fetched).not.toHaveBeenCalled();
    goIdle();
    await settled();
    expect(sent()).toEqual(['first', 'view_item_list', 'last']);
  });

  it('goes at once with a crash report, which may have only this moment', async () => {
    const { startPostHogAfterBoot, analytics, trackEvent, init, sent } = await fresh();
    startPostHogAfterBoot();
    trackEvent('before_the_crash');
    analytics.trackError(new Error('render crash'), 'react-error-boundary', true);
    nothingLeftWaiting();
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(['before_the_crash', 'exception']);
    pageLoads();
    await vi.advanceTimersByTimeAsync(10_000);
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
  });

  // The next thing after a checkout begins is Stripe's page, and the tab can
  // be closed as soon as the gems are seen to have landed.
  it.each([
    ['begin_checkout', (analytics) => analytics.trackBeginCheckout({ bundleId: 'gems_small', gems: 50, price: 0.99 })],
    ['purchase', (analytics) => analytics.trackPurchase({ itemId: 'gems_small', itemName: '50 gems', price: 0.99, currency: 'USD' })],
  ])('goes at once with a %s', async (name, raise) => {
    const { startPostHogAfterBoot, analytics, init, sent } = await fresh();
    startPostHogAfterBoot();
    raise(analytics);
    nothingLeftWaiting();
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([name]);
  });

  it('goes at once with a crash report raised while waiting for an idle moment', async () => {
    readyState('complete');
    const { startPostHogAfterBoot, analytics, init } = await fresh();
    startPostHogAfterBoot();
    await vi.advanceTimersByTimeAsync(2000);
    expect(idle).toHaveLength(1);
    analytics.trackError(new Error('boom'), 'shop');
    expect(cancelIdle).toHaveBeenCalledTimes(1);
    nothingLeftWaiting();
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
  });

  // The door has not let anyone in: a crash there is no way round it.
  it('stays held when nobody has been let in, a crash report included', async () => {
    const { analytics, fetched } = await fresh();
    analytics.trackError(new Error('boom'), 'react-error-boundary', true);
    await vi.advanceTimersByTimeAsync(10_000);
    await settled();
    expect(fetched).not.toHaveBeenCalled();
  });

  // A page being left cannot finish a 225 kB download, so none is begun.
  it('starts no download from a page that is being left', async () => {
    const { startPostHogAfterBoot, trackEvent, fetched } = await fresh();
    startPostHogAfterBoot();
    trackEvent('practice_start');
    window.dispatchEvent(new Event('pagehide'));
    document.dispatchEvent(new Event('visibilitychange'));
    await settled();
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('the player\'s choice while it waits', () => {
  it('starts at once when "Allow" is pressed', async () => {
    localStorage.removeItem(CONSENT_KEY);
    const { startPostHogAfterBoot, initializePostHog, trackEvent, init, sent } = await fresh();
    startPostHogAfterBoot();
    // Nothing to wait for: only the press can start it.
    nothingLeftWaiting();
    trackEvent('raised_at_the_door');
    allow();
    await initializePostHog();
    expect(init).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(['raised_at_the_door']);
  });

  // ConsentNotice asks for a start as it mounts whenever an "Allow" is
  // already on record, which is while the game is still loading.
  it('keeps waiting when a stored "Allow" is only said again', async () => {
    const { startPostHogAfterBoot, initializePostHog, fetched, init } = await fresh();
    startPostHogAfterBoot();
    await initializePostHog();
    await settled();
    expect(fetched).not.toHaveBeenCalled();
    pageLoads();
    await vi.advanceTimersByTimeAsync(2000);
    goIdle();
    await settled();
    expect(init).toHaveBeenCalledTimes(1);
  });

  it('never fetches the SDK once refused, and sends nothing held before the refusal', async () => {
    const { startPostHogAfterBoot, initializePostHog, dropQueuedAnalytics, analytics, trackEvent, fetched, init, sent } = await fresh();
    startPostHogAfterBoot();
    trackEvent('before_the_refusal');
    // Settings' Refuse.
    refuse();
    dropQueuedAnalytics();
    analytics.reset();
    nothingLeftWaiting();
    analytics.trackError(new Error('boom'), 'shop');
    pageLoads();
    await vi.advanceTimersByTimeAsync(10_000);
    await settled();
    expect(fetched).not.toHaveBeenCalled();

    // Allowed after all: a press, so at once.
    allow();
    trackEvent('after_the_press');
    await initializePostHog();
    expect(init).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(['after_the_press']);
  });

  it('starts at once for a refusal taken back while it would still have waited', async () => {
    const { startPostHogAfterBoot, initializePostHog, dropQueuedAnalytics, init } = await fresh();
    startPostHogAfterBoot();
    refuse();
    dropQueuedAnalytics();
    allow();
    await initializePostHog();
    expect(init).toHaveBeenCalledTimes(1);
    nothingLeftWaiting();
  });

  it('sends nothing held before a refusal in another tab that came while the SDK was on its way', async () => {
    const { startPostHogAfterBoot, initializePostHog, analytics, trackEvent, init, sent } = await fresh();
    startPostHogAfterBoot();
    trackEvent('before_the_refusal');
    analytics.trackError(new Error('boom'), 'shop'); // the download begins
    refuse();                                        // the other tab
    await settled();
    expect(init).not.toHaveBeenCalled();
    allow();
    await initializePostHog();
    expect(sent()).toEqual([]);
  });

  it('never fetches the SDK when another tab refused, and lets go of what was held', async () => {
    const { startPostHogAfterBoot, initializePostHog, trackEvent, fetched, sent } = await fresh();
    startPostHogAfterBoot();
    trackEvent('before_the_refusal');
    refuse();
    pageLoads();
    await vi.advanceTimersByTimeAsync(2000);
    goIdle();
    await settled();
    expect(fetched).not.toHaveBeenCalled();
    nothingLeftWaiting();

    allow();
    await initializePostHog();
    expect(sent()).toEqual([]);
  });
});

describe('a start that fails', () => {
  it('is tried again by a later event, a few times and no more', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { startPostHogAfterBoot, trackEvent, init, sent } = await fresh(() => { throw new Error('SDK unavailable'); });
    readyState('complete');
    startPostHogAfterBoot();
    trackEvent('held');
    await vi.advanceTimersByTimeAsync(2000);
    goIdle();
    await settled();
    expect(init).toHaveBeenCalledTimes(1);

    init.mockImplementation(() => {});
    trackEvent('later');
    await settled();
    expect(init).toHaveBeenCalledTimes(2);
    expect(sent()).toEqual(['held', 'later']);
    nothingLeftWaiting();
  });
});
