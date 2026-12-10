import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MODIFIERS } from '@/lib/dailyFight';

// The board's sound and server sync are side effects these tests have no use
// for (as in GameBoard.test.jsx).
vi.mock('@/utils/sounds', () => ({ playSound: () => {} }));
vi.mock('../../utils/supabaseClient', () => ({
  syncBattleResult: () => Promise.resolve(),
  syncPlayerLevel: () => Promise.resolve(),
}));
vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));
vi.mock('@/lib/replay/client', () => ({
  saveReplay: () => Promise.resolve(null),
  openReplay: () => {},
}));

import GameBoard from './GameBoard';
import { useGameStore, ALL_CARDS } from '../../stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// The one device-wide key every tab's store writes its whole save under.
const KEY = 'terrible-teddies-storage';
const stored = () => JSON.parse(localStorage.getItem(KEY)).state;

const TONIGHT = '2026-12-10';
const LAST_NIGHT = '2026-12-09';
const nightly = {
  key: TONIGHT,
  modifier: MODIFIERS.find((mod) => mod.id === 'open-bar'),
  crewName: 'The Door Staff',
  deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 4),
};

let container;
let root;
let mounted;

const hide = () => Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });

beforeEach(() => {
  localStorage.clear();
  // This module's store is tab A. Its save is in storage, as every set puts it.
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({
    difficulty: 'easy',
    firstFightSeen: true,
    dailyKey: LAST_NIGHT,
    dailyResult: 'win',
    dailyStreak: 2,
    dailyBest: 2,
    cardPacks: 0,
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  mounted = false;
});

afterEach(async () => {
  delete document.visibilityState;
  if (mounted) await act(async () => root.unmount());
  container.remove();
});

// Tab B: the same game in another tab of this browser. A store of its own,
// loaded from the same storage, as a second page load would be.
const openTabB = async () => {
  vi.resetModules();
  const { useGameStore: tabB } = await import('../../stores/gameStore');
  return tabB;
};

describe('a hidden tab that gives up its battle', () => {
  // persist writes the whole save on every set. A hidden tab's copy can be
  // older than the save, and a tab closed from the tab strip fires pagehide
  // without coming back to the front, so nothing re-read it
  // (useRehydrateOnFocus): booking the walk-away wrote the old copy over
  // everything the other tab had earned since.
  it.each([
    ['is closed from the tab strip', () => {
      window.dispatchEvent(new Event('pagehide'));
    }],
    ['has its board taken away', () => {
      root.unmount();
      mounted = false;
    }],
  ])('keeps the night, the pack and the coins another tab won meanwhile when it %s', async (_how, leave) => {
    // Tab A deals tonight's Nightly, and goes to the background.
    await act(async () => {
      root.render(<GameBoard onBackToMenu={() => {}} daily={nightly} />);
    });
    mounted = true;
    const keep = [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Keep hand');
    if (keep) await act(async () => { keep.click(); });
    hide();

    // Tab B sits tonight's Nightly too, and wins night 3, which pays a pack.
    let tabB;
    await act(async () => { tabB = await openTabB(); });
    const night = tabB.getState().recordDailyResult(true, TONIGHT);
    expect(night.paid).toEqual({ night: 3, packs: 1 });
    tabB.getState().recordBattleResult(true, 12, 0, 20, 3, 0);
    const won = stored();
    expect(won).toMatchObject({ dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: 3, cardPacks: 1 });

    // Tab A goes. What it books lands in the same task: a page that is going
    // away does not wait for a promise.
    let after;
    act(() => {
      leave();
      after = stored();
    });

    // Tonight stays tab B's win, with its streak and its pack...
    expect(after).toMatchObject({
      dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: 3, dailyBest: 3, cardPacks: 1,
    });
    expect(after.coins).toBeGreaterThanOrEqual(won.coins);
    expect(after.totalWins).toBe(won.totalWins);
    // ...and tab A's walk-away is still a loss, booked on top of it.
    expect(after.totalBattles).toBe(won.totalBattles + 1);
    expect(after.totalLosses).toBe(won.totalLosses + 1);
    expect(after.currentWinStreak).toBe(0);
    expect(useGameStore.getState()).toMatchObject({ dailyResult: 'win', dailyStreak: 3, cardPacks: 1 });
  });

  // What the re-read finds can be another account's save: a sign-in in
  // another tab binds the device's save to that account (bindToUser), and
  // the save this tab dealt from is no longer there. Its battle is not that
  // account's to lose, and that save is not this tab's to write over.
  it('books nothing into the save of an account another tab has signed in since', async () => {
    useGameStore.setState({ ownerUserId: 'account-x', currentWinStreak: 3, totalBattles: 9 });
    await act(async () => {
      root.render(<GameBoard onBackToMenu={() => {}} />);
    });
    mounted = true;
    const keep = [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Keep hand');
    if (keep) await act(async () => { keep.click(); });
    hide();

    let tabB;
    await act(async () => { tabB = await openTabB(); });
    tabB.getState().bindToUser('account-y');
    tabB.getState().recordBattleResult(true, 12, 0, 20, 3, 0);
    const theirs = stored();
    expect(theirs).toMatchObject({ ownerUserId: 'account-y', totalBattles: 1, totalWins: 1, currentWinStreak: 1 });

    let after;
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
      after = stored();
    });
    expect(after).toEqual(theirs);
  });

  // pagehide also fires as a page goes into the back/forward cache, and a
  // restore brings the board back as it was, mid-battle. A walk-away that
  // was booked comes back as that defeat, so the battle cannot book again.
  it('comes back from the back/forward cache as the defeat its walk-away booked', async () => {
    const onBackToMenu = vi.fn();
    useGameStore.setState({ ownerUserId: 'account-x', currentWinStreak: 3, totalBattles: 9, totalLosses: 0 });
    await act(async () => {
      root.render(<GameBoard onBackToMenu={onBackToMenu} />);
    });
    mounted = true;
    const keep = [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Keep hand');
    if (keep) await act(async () => { keep.click(); });
    hide();

    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    });
    const booked = stored();
    expect(booked).toMatchObject({ totalBattles: 10, totalLosses: 1, currentWinStreak: 0 });

    delete document.visibilityState;
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    expect(container.querySelector('[role="dialog"][aria-label="Defeat"]')).not.toBeNull();
    expect(onBackToMenu).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    mounted = false;
    expect(stored()).toEqual(booked);
  });

  // The same restore after a walk-away that booked nothing, because the save
  // had passed to another account. No save recorded a defeat, so none is
  // shown; and the battle is not played on, since all it could book now
  // would land in the other account's save. The board is left instead.
  it('shows no defeat, and leaves the board, when it comes back from a walk-away that booked nothing', async () => {
    const onBackToMenu = vi.fn();
    useGameStore.setState({ ownerUserId: 'account-x', currentWinStreak: 3, totalBattles: 9 });
    await act(async () => {
      root.render(<GameBoard onBackToMenu={onBackToMenu} />);
    });
    mounted = true;
    const keep = [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Keep hand');
    if (keep) await act(async () => { keep.click(); });
    hide();

    let tabB;
    await act(async () => { tabB = await openTabB(); });
    tabB.getState().bindToUser('account-y');
    tabB.getState().recordBattleResult(true, 12, 0, 20, 3, 0);
    const theirs = stored();

    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    });
    expect(stored()).toEqual(theirs);

    delete document.visibilityState;
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    expect(container.querySelector('[role="dialog"][aria-label="Defeat"]')).toBeNull();
    expect(onBackToMenu).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
    mounted = false;
    expect(stored()).toEqual(theirs);
  });

  // The walk-away is booked from pagehide, and the page will not wait for a
  // promise. The re-read it needs must have landed by the time rehydrate
  // returns, as it does with localStorage (persist reads it synchronously).
  it('re-reads the save before rehydrate returns', () => {
    const raw = JSON.parse(localStorage.getItem(KEY));
    localStorage.setItem(KEY, JSON.stringify({ ...raw, state: { ...raw.state, coins: 777, cardPacks: 4 } }));
    useGameStore.persist.rehydrate();
    expect(useGameStore.getState()).toMatchObject({ coins: 777, cardPacks: 4 });
  });
});
