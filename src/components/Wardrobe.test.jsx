import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import Wardrobe from './Wardrobe';
import { REPEAT_BUY_MS } from './StoreTile';
import { useToast, resetToasts } from '@/components/ui/use-toast';
import { useGameStore } from '@/stores/gameStore';
import { WARDROBE, wardrobeItem, wardrobeLong } from '@/lib/wardrobe';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// A gem look's Buy, a dozen rows down, opened its question at the top of the
// list and its refusals too: on a phone the press did nothing anyone could see.
describe('the Wardrobe', () => {
  let host;
  let root;
  let toasts;
  const casino = wardrobeItem('casino-felt');
  const get = () => useGameStore.getState();
  const Probe = () => { toasts = useToast().toasts; return null; };
  const button = (name) => [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
  const press = (name) => act(() => { button(name).click(); });
  const confirm = () => [...host.querySelectorAll('[role="dialog"]')].find((d) => d.getAttribute('aria-label') !== 'Wardrobe');
  const armed = () => act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    resetToasts();
    useGameStore.setState({
      coins: 0, gems: 60, gemDebt: 0, unlockedCosmetics: [], animationsEnabled: false,
      equippedCardBack: 'house-back', equippedBoard: 'house-board', equippedFinish: 'matte', equippedAvatar: 'bare-ring', equippedLine: 'house-line',
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<><Wardrobe onClose={() => {}} /><Probe /></>));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    resetToasts();
  });

  it('asks for gems in the confirm every other gem spend uses, over the list', () => {
    press(`Buy ${wardrobeLong(casino)} for ${casino.price} gems`);
    expect(get().gems).toBe(60);
    expect(confirm().textContent).toContain(`Buy ${wardrobeLong(casino)}?`);
    expect(document.activeElement).toBe(button('Cancel'));
    // The second click of the double-click that opened it buys nothing.
    press(`Buy for ${casino.price} gems`);
    expect(get().gems).toBe(60);
    armed();
    press(`Buy for ${casino.price} gems`);
    expect(get().gems).toBe(60 - casino.price);
    expect(get().equippedBoard).toBe(casino.id);
    expect(confirm()).toBeUndefined();
    expect(toasts[0].description).toBe(`${casino.label} is what you're wearing.`);
  });

  it('says why a look it cannot sell stays on the rail, and asks nothing', () => {
    act(() => useGameStore.setState({ gems: 20 }));
    press(`Buy ${wardrobeLong(casino)} for ${casino.price} gems`);
    expect(confirm()).toBeUndefined();
    expect(toasts[0]).toMatchObject({ title: 'Not enough gems', description: `${casino.label} is 50 gems. You have 20.` });
    const rope = wardrobeItem('velvet-rope');
    act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
    press(`Buy ${wardrobeLong(rope)} for ${rope.price} coins`);
    expect(toasts[0]).toMatchObject({ title: 'Not enough coins', description: `${rope.label} is 400 coins. You have 0.` });
    expect(get().unlockedCosmetics).toEqual([]);
  });

  it('a look already on takes no press, whichever part of you it goes on', () => {
    const before = get();
    for (const item of WARDROBE.filter((look) => look.price === 0)) {
      const worn = button(`${item.label}, wearing`);
      expect(worn, item.id).toBeTruthy();
      press(`${item.label}, wearing`);
    }
    expect(host.querySelector('[role="status"]').textContent).toBe('');
    expect(get()).toBe(before);
  });

  it('keeps brass for the one press that spends, with the price on every other', () => {
    const list = [...host.querySelectorAll('[aria-label^="Buy "]')];
    expect(list).toHaveLength(WARDROBE.filter((item) => item.price > 0).length);
    for (const row of list) {
      expect(row.className).toContain('btn-glass');
      expect(row.className).not.toContain('btn-brass');
      expect(row.textContent).toMatch(/^[\d,]+$/);
    }
  });
});
