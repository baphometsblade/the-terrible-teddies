import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('@/lib/replay/client', () => ({
  listReplays: vi.fn(),
  openReplay: vi.fn(),
}));

import PlayerStats from './PlayerStats';
import { listReplays, openReplay } from '@/lib/replay/client';
import { markNight } from '@/lib/replay/marks';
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
    expect(titles()).toEqual(['Ada · Chuck']);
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

  // A starred or shared night is kept however many come after it, and this list
  // is the only way back to it. The bar sends fifty ordinary nights and the kept
  // ones on top of them, newest first.
  it('lists a kept night first, however many ordinary ones are newer', async () => {
    const at = (minutes) => new Date(Date.UTC(2026, 11, 1, 12, 0) - minutes * 60_000).toISOString();
    const ordinary = Array.from({ length: 50 }, (_, index) => ({
      id: `n${index}`, kind: 'house', privacy: 'participants', starred: false, names: ['Ada', 'Chuck'], created_at: at(index),
    }));
    await mount([
      ...ordinary,
      { id: 'starred', kind: 'house', privacy: 'participants', starred: true, names: ['Ada', 'Chuck'], created_at: at(100) },
      { id: 'shared', kind: 'pvp', privacy: 'public', starred: false, names: ['Ada', 'Bea'], created_at: at(200) },
    ]);
    expect(watchButtons()).toHaveLength(52);
    const opens = watchButtons().map((b) => { act(() => { b.click(); }); return openReplay.mock.lastCall[0].id; });
    expect(opens).toEqual(['starred', 'shared', ...ordinary.map((row) => row.id)]);
    expect(watchButtons()[0].textContent).toMatch(/Starred/);
    expect(watchButtons()[1].textContent).toMatch(/Shared/);
    expect(watchButtons()[2].textContent).not.toMatch(/starred|shared/i);
  });

  it('tells two nights under the same names apart, by what they were and when', async () => {
    await mount([
      { id: 'n1', kind: 'house', privacy: 'participants', starred: false, names: ['Ada', 'Chuck'], created_at: '2026-12-02T10:15:00Z' },
      { id: 'n2', kind: 'house', privacy: 'participants', starred: false, names: ['Ada', 'Chuck'], created_at: '2026-12-02T10:05:00Z' },
      { id: 'n3', kind: 'ghost', privacy: 'participants', starred: false, names: ['Ada', 'Chuck'], created_at: '2026-12-02T10:05:00Z' },
    ]);
    const rows = watchButtons().map((b) => b.textContent);
    expect(new Set(rows).size).toBe(3);
    expect(rows[0]).toContain('House fight');
    expect(rows[2]).toContain('Ladder fight');
    expect(titles()).toEqual(['Ada · Chuck', 'Ada · Chuck', 'Ada · Chuck']);
  });

  // The night is opened over this list, which stays up behind it.
  it('shows a star given or a share taken back while the night was open', async () => {
    await mount([
      { id: 'n1', kind: 'house', privacy: 'participants', starred: false, names: ['Ada', 'Chuck'] },
      { id: 'n2', kind: 'house', privacy: 'public', starred: false, names: ['Ada', 'Bea'] },
    ]);
    const notes = () => watchButtons().map((b) => b.children[1].textContent);
    expect(notes()).toEqual(['House fight · Shared', 'House fight']);
    act(() => { markNight('n1', { starred: true }); });
    act(() => { markNight('n2', { privacy: 'participants' }); });
    expect(titles()).toEqual(['Ada · Chuck', 'Ada · Bea']);
    expect(notes()).toEqual(['House fight · Starred', 'House fight']);
  });

  it('lists no nights section when there are none', async () => {
    await mount([]);
    expect(host.textContent).not.toContain('The nights');
  });
});
