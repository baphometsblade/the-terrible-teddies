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
    for (const screen of [undefined, '', 'pub']) {
      const p = page({ screen });
      expect(reloadForStaleChunk(p), String(screen)).toBe(true);
    }
  });

  // A live battle books a loss when the page goes, and the Deck Builder may
  // hold a deck that has not been saved.
  it('does not reload over a live battle or the Deck Builder, and notes nothing', () => {
    for (const screen of ['battle', 'deck']) {
      const p = page({ screen });
      expect(reloadForStaleChunk(p), screen).toBe(false);
      expect(p.reload, screen).not.toHaveBeenCalled();
      expect(p.storage.m.size, screen).toBe(0);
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

  const fakeWindow = ({ screen, storage = memory() } = {}) => {
    const win = new EventTarget();
    win.document = { documentElement: { dataset: { screen } } };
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
