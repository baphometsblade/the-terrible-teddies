import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

// The room's server calls, answered here. Every one the component imports is
// listed: vi.mock replaces the module whole.
vi.mock('@/lib/social/client', () => ({
  loadRoom: vi.fn(() => Promise.resolve({ ok: true })),
  loadFollows: vi.fn(() => Promise.resolve({ rows: [] })),
  loadGangs: vi.fn(() => Promise.resolve({ rows: [] })),
  loadCup: vi.fn(() => Promise.resolve({ rows: [] })),
  followPlayer: vi.fn(),
  unfollowPlayer: vi.fn(),
  createGang: vi.fn(),
  joinGang: vi.fn(),
  leaveGang: vi.fn(),
  enterCup: vi.fn(),
  drawCup: vi.fn(),
  setGreeting: vi.fn(),
  matchAside: vi.fn(),
  setRival: vi.fn(),
  clearRival: vi.fn(),
  submitReport: vi.fn(),
  redeemReferral: vi.fn(),
  loadLineup: vi.fn(),
  ticketFrom: vi.fn(() => null),
  reasonText: vi.fn(() => 'unavailable'),
}));
// The friends bar has its own server calls and its own tests.
vi.mock('./FriendsBar', () => ({ default: () => null }));
vi.mock('@/lib/replay/client', () => ({
  feedReplays: vi.fn(),
  openReplay: vi.fn(),
}));

import SocialRoom from './SocialRoom';
import { feedReplays, openReplay } from '@/lib/replay/client';
import { useGameStore } from '@/stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;

const mount = async (rows) => {
  feedReplays.mockResolvedValue({ ok: true, rows });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<SocialRoom onStartBrawl={() => {}} />); });
};
const watchButtons = () => [...host.querySelectorAll('button')].filter((b) => b.textContent.endsWith('Watch it back'));
const titles = () => watchButtons().map((b) => b.firstElementChild.textContent);

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  feedReplays.mockReset();
  openReplay.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = null;
  root = null;
});

// The feed is other players' nights, and a row's `names` is whatever their log
// said. A string's `join` is not a function and an object is not a React
// child, so one such row used to take the whole back room down with it.
describe("the back room's feed of nights", () => {
  it('titles a night by the two names in its log', async () => {
    await mount([{ id: 'r1', names: ['Ada', 'Bea'] }]);
    expect(titles()).toEqual(['Ada · Bea']);
  });

  it('draws every row, whatever the names of a row hold', async () => {
    await mount([
      { id: 'r1', names: 'oops' },
      { id: 'r2', names: 5 },
      { id: 'r3', names: { 0: 'Ada', 1: 'Bea', length: 2 } },
      { id: 'r4', names: [{ x: 1 }, 7] },
      { id: 'r5' },
      { id: 'r6', names: null },
      { id: 'r7', names: [1, 'Cy', {}, 'Di', 'Ed'] },
      { id: 'r8', names: ['Fay', 'Gus'] },
    ]);
    expect(titles()).toEqual([
      'A night', 'A night', 'A night', 'A night', 'A night', 'A night', 'Cy · Di', 'Fay · Gus',
    ]);
  });

  it('still opens the night a poisoned row stands for', async () => {
    await mount([{ id: 'r1', names: 'oops' }]);
    act(() => { watchButtons()[0].click(); });
    expect(openReplay).toHaveBeenCalledWith({ id: 'r1' });
  });

  it('says there is nothing when there is nothing', async () => {
    await mount([]);
    expect(host.textContent).toContain('Nothing they left the door open for.');
    expect(watchButtons()).toEqual([]);
  });
});
