import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { NAUGHTY_LIST_SEASON } from '@/data/naughtyList';
import { applySeasonSnapshot, resetSeasonSnapshot } from '@/lib/seasons';
import { floorClock } from '@/lib/seasonFloorCopy';
import { doorClock } from '@/lib/seasonDoorCopy';
import SeasonLine from './SeasonLine';

let mounted = [];
const render = () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(createElement(SeasonLine)));
  mounted.push({ host, root });
  return host;
};

const load = (status, extra = {}) => applySeasonSnapshot({
  serverNow: '2026-12-05T00:00:00.000Z',
  seasons: [{ ...NAUGHTY_LIST_SEASON, status, ...extra }],
  loaded: true,
  previewId: '',
});

beforeEach(() => {
  resetSeasonSnapshot();
  vi.useFakeTimers();
});

afterEach(() => {
  for (const { host, root } of mounted) {
    act(() => root.unmount());
    host.remove();
  }
  mounted = [];
  resetSeasonSnapshot();
  vi.useRealTimers();
});

describe('SeasonLine', () => {
  it('says nothing until the server has a row', () => {
    expect(render().querySelector('[data-season-tease]')).toBeNull();
  });

  it('counts the open party down from the server, with no odds and no button', () => {
    load('active');
    const host = render();
    const line = host.querySelector('[data-season-tease]');
    expect(line.getAttribute('data-season-tease')).toBe('active');
    expect(line.textContent).toContain('The Naughty List');
    expect(line.textContent).toContain(floorClock('32d 14h'));
    expect(line.textContent).not.toMatch(/%|odds/i);
    expect(host.querySelector('button')).toBeNull();
  });

  it('counts a shut door and does not call it open', () => {
    load('upcoming', { starts_at: '2026-12-08T14:00:00.000Z' });
    const line = render().querySelector('[data-season-tease]');
    expect(line.getAttribute('data-season-tease')).toBe('upcoming');
    expect(line.textContent).toContain(doorClock('3d 14h'));
    expect(line.textContent).not.toContain('On the floor');
  });
});
