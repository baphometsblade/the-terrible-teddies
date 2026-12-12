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
import { enterCup, drawCup, followPlayer, joinGang, reasonText } from '@/lib/social/client';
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
  for (const call of [enterCup, drawCup, followPlayer, joinGang, reasonText]) call.mockClear();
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

// The server answers one reason code in several places ('capped' is a follow
// limit, a full gang and the cup's three dances, among others), so a screen
// says where it asked and the words are the place's (reasonText's table, and
// refusalCopy.test.js, hold the lines themselves).
describe('what a refusal says where the room asked', () => {
  const press = async (label) => {
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
    expect(button, label).toBeTruthy();
    await act(async () => { button.click(); });
  };
  const type = async (id, value) => {
    const input = host.querySelector(`#${id}`);
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const notice = () => host.querySelector('[role="status"]')?.textContent;

  beforeEach(() => {
    reasonText.mockImplementation((result, context) => `${context ?? 'nowhere'}: ${result?.reason}`);
  });
  afterEach(() => {
    reasonText.mockImplementation(() => 'unavailable');
  });

  it('asks as a follow when a follow is refused', async () => {
    followPlayer.mockResolvedValue({ ok: false, reason: 'capped' });
    await mount([]);
    await type('room-code', 'abcdef1234');
    await press('Follow');
    expect(followPlayer).toHaveBeenCalledWith('abcdef1234');
    expect(reasonText).toHaveBeenCalledWith({ ok: false, reason: 'capped' }, 'follow');
    expect(notice()).toBe('follow: capped');
  });

  it('asks as a gang when a join is refused', async () => {
    joinGang.mockResolvedValue({ ok: false, reason: 'capped' });
    await mount([]);
    await type('gang-join', 'abcd');
    await press('Join that tag');
    expect(joinGang).toHaveBeenCalledWith('ABCD');
    expect(reasonText).toHaveBeenCalledWith({ ok: false, reason: 'capped' }, 'gang');
    expect(notice()).toBe('gang: capped');
  });

  it('asks as the cup when the dance is refused, and not when the entry is', async () => {
    enterCup.mockResolvedValue({ ok: true });
    drawCup.mockResolvedValue({ ok: false, reason: 'capped' });
    await mount([]);
    await press('Enter, then dance');
    expect(reasonText).toHaveBeenCalledWith({ ok: false, reason: 'capped' }, 'cup');
    expect(notice()).toBe('cup: capped');

    // Entering is its own answer (a deck to leave out first), worded as ever.
    enterCup.mockResolvedValue({ ok: false, reason: 'deck' });
    drawCup.mockClear();
    reasonText.mockClear();
    await press('Enter, then dance');
    expect(drawCup).not.toHaveBeenCalled();
    expect(reasonText).toHaveBeenCalledWith({ ok: false, reason: 'deck' });
    expect(notice()).toBe('nowhere: deck');
  });
});
