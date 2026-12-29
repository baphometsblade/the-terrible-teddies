import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('@/lib/replay/client', () => ({
  listReplays: vi.fn(),
  openReplay: vi.fn(),
}));

import PlayerStats from './PlayerStats';
import { listReplays, openReplay } from '@/lib/replay/client';
import { useGameStore } from '@/stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;

const mount = async (rows) => {
  listReplays.mockResolvedValue({ ok: true, rows });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  // The list is only asked for with a session (App passes the one it holds).
  const session = { access_token: 'token', user: { id: 'user-1' } };
  await act(async () => { root.render(createElement(PlayerStats, { onClose() {}, session })); });
};
const watchButtons = () => [...host.querySelectorAll('button')].filter((b) => b.textContent.endsWith('Watch it back'));
const titles = () => watchButtons().map((b) => b.firstElementChild.textContent);

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ animationsEnabled: false });
  listReplays.mockReset();
  openReplay.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = null;
  root = null;
});

// The nights a player kept are listed by the names in their log. A row from
// before the server looked at names can hold anything; a string's `join` is
// not a function and an object is not a React child, so one such row blanked
// the whole stats dialog.
describe("Player Stats' nights", () => {
  it('titles a night by the two names in its log', async () => {
    await mount([{ id: 'n1', names: ['Ada', 'Chuck'], kind: 'house' }]);
    expect(titles()).toEqual(['Ada · Chuck · House']);
  });

  it('draws every row, whatever the names of a row hold', async () => {
    await mount([
      { id: 'n1', names: 'oops' },
      { id: 'n2', names: 5 },
      { id: 'n3', names: { 0: 'Ada', length: 1 } },
      { id: 'n4', names: [{ x: 1 }, 7] },
      { id: 'n5' },
      { id: 'n6', names: ['Bea', 'Cy', 'Di'] },
    ]);
    expect(titles()).toEqual(['A night', 'A night', 'A night', 'A night', 'A night', 'Bea · Cy']);
    // The rest of the dialog drew around them.
    expect(host.querySelector('h2')).not.toBeNull();
    expect(host.textContent).toContain('Rap Sheet');
  });

  it('opens the night a poisoned row stands for', async () => {
    await mount([{ id: 'n1', names: { x: 1 } }]);
    act(() => { watchButtons()[0].click(); });
    expect(openReplay).toHaveBeenCalledWith({ id: 'n1' });
  });

  it('lists no nights section when there are none', async () => {
    await mount([]);
    expect(host.textContent).not.toContain('The nights');
  });
});
