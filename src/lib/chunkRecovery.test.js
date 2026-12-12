import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  reloadForStaleChunk, watchForStaleChunks, CHUNK_RELOAD_KEY, CHUNK_RELOAD_GAP_MS,
} from './chunkRecovery';

const memory = (initial = {}) => {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    m,
  };
};
const NOW = 1_800_000_000_000;

describe('reloadForStaleChunk', () => {
  const page = (over = {}) => ({ screen: undefined, storage: memory(), now: NOW, reload: vi.fn(), ...over });

  it('reloads the page, and notes when', () => {
    const p = page();
    expect(reloadForStaleChunk(p)).toBe(true);
    expect(p.reload).toHaveBeenCalledTimes(1);
    expect(p.storage.m.get(CHUNK_RELOAD_KEY)).toBe(String(NOW));
  });

  it('reloads from the menu and from the screens that hold nothing a reload would lose', () => {
    for (const screen of [undefined, '', 'collection', 'shop']) {
      const p = page({ screen });
      expect(reloadForStaleChunk(p), String(screen)).toBe(true);
    }
  });

  // A live battle books a loss when the page goes, the Deck Builder may hold a
  // deck that has not been saved, and a Pub Brawl match lives in the page's
  // state and is not picked up again.
  it('does not reload over a live battle, the Deck Builder or a Pub Brawl table, and notes nothing', () => {
    for (const screen of ['battle', 'deck', 'pub']) {
      const p = page({ screen });
      expect(reloadForStaleChunk(p), screen).toBe(false);
      expect(p.reload, screen).not.toHaveBeenCalled();
      expect(p.storage.m.size, screen).toBe(0);
    }
  });

  // The service worker answers a navigation it cannot make with its offline
  // page, which would replace a game that still plays from the local save.
  it('does not reload while the browser says it is offline, and notes nothing', () => {
    const p = page({ online: false });
    expect(reloadForStaleChunk(p)).toBe(false);
    expect(p.reload).not.toHaveBeenCalled();
    expect(p.storage.m.size).toBe(0);
  });

  it('reloads when the browser says it is online, and when it does not say', () => {
    for (const online of [true, undefined]) {
      const p = page({ online });
      expect(reloadForStaleChunk(p), String(online)).toBe(true);
    }
  });

  it('reloads once a minute at most, so a failure that outlasts the reload ends in the notice', () => {
    const recent = page({ storage: memory({ [CHUNK_RELOAD_KEY]: String(NOW - 30_000) }) });
    expect(reloadForStaleChunk(recent)).toBe(false);
    expect(recent.reload).not.toHaveBeenCalled();

    const justUnder = page({ storage: memory({ [CHUNK_RELOAD_KEY]: String(NOW - (CHUNK_RELOAD_GAP_MS - 1)) }) });
    expect(reloadForStaleChunk(justUnder)).toBe(false);

    const gapOver = page({ storage: memory({ [CHUNK_RELOAD_KEY]: String(NOW - CHUNK_RELOAD_GAP_MS) }) });
    expect(reloadForStaleChunk(gapOver)).toBe(true);
    expect(gapOver.storage.m.get(CHUNK_RELOAD_KEY)).toBe(String(NOW));
  });

  it('does not trust a note a clock set back left far in the future, or one that is not a time', () => {
    for (const note of [String(NOW + 3_600_000), 'soon', '']) {
      const p = page({ storage: memory({ [CHUNK_RELOAD_KEY]: note }) });
      expect(reloadForStaleChunk(p), note).toBe(true);
    }
  });

  // Without the guard a failure that outlasts the reload would loop, so where
  // it cannot be kept, nothing is reloaded.
  it('does not reload where the note cannot be read or kept', () => {
    const cannotRead = { getItem: () => { throw new DOMException('denied', 'SecurityError'); }, setItem: () => {} };
    const cannotWrite = { getItem: () => null, setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } };
    for (const storage of [cannotRead, cannotWrite, null]) {
      const p = page({ storage });
      expect(reloadForStaleChunk(p)).toBe(false);
      expect(p.reload).not.toHaveBeenCalled();
    }
  });
});

describe('watchForStaleChunks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => { vi.useRealTimers(); });

  // `pubTable` stands for the wrapper Pub Brawl draws; <html> does not name it.
  const fakeWindow = ({ screen, storage = memory(), online, pubTable = false } = {}) => {
    const win = new EventTarget();
    win.document = {
      documentElement: { dataset: { screen } },
      querySelector: (selector) => (pubTable && selector === '[data-screen="pub"]' ? {} : null),
    };
    win.navigator = { onLine: online };
    win.sessionStorage = storage;
    win.location = { reload: vi.fn() };
    return win;
  };
  const failToLoad = (win) => win.dispatchEvent(new Event('vite:preloadError'));

  it('reloads when Vite says a chunk would not load', () => {
    const win = fakeWindow();
    watchForStaleChunks(win);
    failToLoad(win);
    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  it('reloads once a minute: the second failure shows the notice instead', () => {
    const win = fakeWindow();
    watchForStaleChunks(win);
    failToLoad(win);
    failToLoad(win);
    vi.advanceTimersByTime(CHUNK_RELOAD_GAP_MS - 1);
    failToLoad(win);
    expect(win.location.reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    failToLoad(win);
    expect(win.location.reload).toHaveBeenCalledTimes(2);
  });

  it('reads the screen when the failure comes, not when it started listening', () => {
    const win = fakeWindow();
    watchForStaleChunks(win);
    win.document.documentElement.dataset.screen = 'battle';
    failToLoad(win);
    expect(win.location.reload).not.toHaveBeenCalled();
    delete win.document.documentElement.dataset.screen;
    failToLoad(win);
    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  // Battle and the Deck Builder mark <html>; Pub Brawl marks its own wrapper,
  // so the watcher has to look for it (ConsentNotice reads html[data-screen]).
  it('does not reload over a Pub Brawl table, which marks its own wrapper rather than <html>', () => {
    const win = fakeWindow({ pubTable: true });
    watchForStaleChunks(win);
    failToLoad(win);
    expect(win.location.reload).not.toHaveBeenCalled();
    expect(win.sessionStorage.m.size).toBe(0);
  });

  it('does not reload while offline, and reloads once the connection is back', () => {
    const win = fakeWindow({ online: false });
    watchForStaleChunks(win);
    failToLoad(win);
    expect(win.location.reload).not.toHaveBeenCalled();
    expect(win.sessionStorage.m.size).toBe(0);
    win.navigator.onLine = true;
    failToLoad(win);
    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  it('reloads in a browser with no document.querySelector or navigator to ask', () => {
    const win = fakeWindow();
    delete win.document.querySelector;
    delete win.navigator;
    watchForStaleChunks(win);
    failToLoad(win);
    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload in a browser that blocks site data', () => {
    const win = fakeWindow();
    Object.defineProperty(win, 'sessionStorage', { get() { throw new DOMException('denied', 'SecurityError'); } });
    watchForStaleChunks(win);
    expect(() => failToLoad(win)).not.toThrow();
    expect(win.location.reload).not.toHaveBeenCalled();
  });

  it('stops when told to', () => {
    const win = fakeWindow();
    const stop = watchForStaleChunks(win);
    stop();
    failToLoad(win);
    expect(win.location.reload).not.toHaveBeenCalled();
  });
});
