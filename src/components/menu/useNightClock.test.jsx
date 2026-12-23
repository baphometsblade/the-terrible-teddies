import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { nightKey } from '@/lib/tonight';
import { useNightClock } from './useNightClock';

// One timeout to the next hour the menu could say something new, and none
// left when the menu goes.
describe('the menu\'s clock', () => {
  let host;
  let root;
  let draws;
  const Clock = () => { draws += 1; return useNightClock(); };
  const seen = () => host.textContent;
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 2, 12));
    draws = 0;
    host = document.createElement('div');
    root = createRoot(host);
    act(() => root.render(<Clock />));
  });
  afterEach(() => vi.useRealTimers());

  it('keeps one timer, wakes only when there is something new, and takes it down', () => {
    expect(seen()).toBe(nightKey());
    expect(vi.getTimerCount()).toBe(1);
    const before = draws;
    act(() => { vi.advanceTimersByTime(4.9 * 3_600_000); });
    expect(draws).toBe(before);
    act(() => { vi.advanceTimersByTime(3_600_000); });
    expect(seen()).toBe(nightKey());
    expect(draws).toBeGreaterThan(before);
    expect(vi.getTimerCount()).toBe(1);
    const remove = vi.spyOn(document, 'removeEventListener');
    act(() => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
    expect(remove.mock.calls.some(([type]) => type === 'visibilitychange')).toBe(true);
    remove.mockRestore();
  });
});
