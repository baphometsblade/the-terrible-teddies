import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MODIFIERS } from '@/lib/dailyFight';

// The board's sound and server sync are side effects these tests have no use
// for (as in GameBoard.test.jsx). What would have been sent is kept: nothing
// of one account's battle may go to the server under another's name.
vi.mock('@/utils/sounds', () => ({ playSound: () => {} }));
const serverSyncs = vi.hoisted(() => []);
const battleBooks = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../utils/supabaseClient', () => ({
  syncBattleResult: (...args) => {
    serverSyncs.push(['syncBattleResult', ...args]);
    battleBooks.n += 1;
    return Promise.resolve(true);
  },
  syncPlayerLevel: (...args) => { serverSyncs.push(['syncPlayerLevel', ...args]); return Promise.resolve(); },
  fetchPlayerProfile: async () => ({ total_battles: battleBooks.n }),
}));
vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));
vi.mock('@/lib/replay/client', () => ({
  saveReplay: () => Promise.resolve(null),
  openReplay: () => {},
}));

import GameBoard from './GameBoard';
import { useGameStore, ALL_CARDS } from '../../stores/gameStore';
import { useRehydrateOnFocus } from '../../hooks/useRehydrateOnFocus';
import { leaveBody } from '@/lib/houseLines';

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
  serverSyncs.length = 0;
  battleBooks.n = 0;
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

// Whose battle it is. The store is no witness: every return to the tab puts
// whatever save the device holds into it, mid-battle included
// (useRehydrateOnFocus), and a sign-in in another tab makes that another
// account's. So a glance back at this tab was enough for the battle to pass
// for the newcomer's: closed, left or played out, it was booked on their save
// and sent to the server under their name. The board goes by the account it
// was dealt for instead, and a battle whose save has changed hands is booked
// for nobody and leaves the board.
describe('a battle whose save another account has taken over', () => {
  // App's part, as far as the board can tell: the save re-read on each return
  // to the tab, and the menu once the board has been left.
  const left = vi.fn();
  function Bar(props) {
    useRehydrateOnFocus();
    const [playing, setPlaying] = useState(true);
    if (!playing) return <p>Menu</p>;
    return <GameBoard {...props} onBackToMenu={() => { left(); setPlaying(false); }} />;
  }
  const button = (name) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
  const press = (el) => act(async () => { el.click(); });
  const panel = () => container.querySelector('[role="dialog"][aria-label="Defeat"], [role="dialog"][aria-label="Victory"]');
  const deal = async (props = {}) => {
    await act(async () => { root.render(<Bar {...props} />); });
    mounted = true;
    if (button('Keep hand')) await press(button('Keep hand'));
  };
  const hideTab = async () => {
    hide();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  };
  // The player looks at this tab again, and the store takes the device's save.
  const lookBack = async () => {
    delete document.visibilityState;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  };
  // Another tab, where the device's save passes to `uid`, who plays a battle.
  const signInElsewhere = async (uid) => {
    let tabB;
    await act(async () => { tabB = await openTabB(); });
    tabB.getState().bindToUser(uid);
    tabB.getState().recordBattleResult(true, 12, 0, 20, 3, 0);
    return stored();
  };
  // Account X's battle, and account Y signed in on the device since. The tab
  // has been looked at again, so its store is Y's.
  const handOver = async () => {
    await hideTab();
    const theirs = await signInElsewhere('account-y');
    expect(theirs).toMatchObject({ ownerUserId: 'account-y', totalBattles: 1, totalWins: 1, currentWinStreak: 1 });
    await lookBack();
    expect(useGameStore.getState().ownerUserId).toBe('account-y');
    return theirs;
  };
  // The leave question's way out: a loss, or on a board whose save has changed
  // hands, nothing.
  const confirmLeave = () => press(button('Concede — counts as a loss') ?? button('Leave — costs nothing'));
  const concede = async () => {
    await press(container.querySelector('button[title="Concede"]'));
    await confirmLeave();
  };
  // One swing from over: both sides on 1 HP, a crew that cannot hit back, and
  // a hand of Bar-Fight Barrys.
  const pushovers = [0, 1, 2].map((n) => ({
    id: 990 + n, name: 'Test Pushover', attack: 0, defense: 1, type: 'action', cost: n ? 99 : 1,
    ability: 'none', rarity: 'common',
  }));
  const shortNight = {
    key: TONIGHT,
    modifier: { ...MODIFIERS.find((mod) => mod.id === 'open-bar'), startingHealth: 1 },
    crewName: 'The Door Staff',
    deck: pushovers,
  };
  const waitFor = async (done, what) => {
    for (let waited = 0; !done() && waited < 8000; waited += 100) {
      await act(() => new Promise((resolve) => { setTimeout(resolve, 100); }));
    }
    expect(done(), what).toBeTruthy();
  };
  // Up to the swing that wins it: Barry is on the table and ready.
  const readyToWin = async () => {
    await waitFor(() => button('End Turn'), 'the turn never came');
    await press(container.querySelector('[aria-label="Play Bar-Fight Barry"]'));
    await press(button('End Turn'));
    await waitFor(() => !button('End Turn'), 'Chuck never took his turn');
    await waitFor(() => button('End Turn'), 'the turn never came back');
  };
  const swing = async () => {
    await press(container.querySelector('[aria-label="Select Bar-Fight Barry to attack"]'));
    await press(container.querySelector('[data-field="opponent"]'));
  };

  beforeEach(() => {
    left.mockClear();
    useGameStore.setState({
      ownerUserId: 'account-x', currentWinStreak: 3, totalBattles: 9, totalWins: 9, totalLosses: 0,
      currentDeck: [4, 4, 4, 4, 4, 4],
    });
  });

  it.each([
    ['is closed from the tab strip', () => { window.dispatchEvent(new Event('pagehide')); }],
    ['has its board taken away', () => { root.unmount(); mounted = false; }],
  ])('books nothing when the tab is glanced at, hidden again, and %s', async (_how, go) => {
    await deal({ daily: nightly });
    const theirs = await handOver();
    await hideTab();

    let after;
    act(() => { go(); after = stored(); });
    expect(after).toEqual(theirs);
    expect(serverSyncs).toEqual([]);
  });

  it.each([
    ['the player leaves for the menu', async () => {
      await press(button('← Menu'));
      await confirmLeave();
      expect(container.textContent).toBe('Menu');
    }],
    ['the page is reloaded', async () => { await act(async () => { window.dispatchEvent(new Event('pagehide')); }); }],
    ['the board is taken away', async () => { await act(async () => root.unmount()); mounted = false; }],
  ])('books nothing when the tab is in view and %s', async (_how, go) => {
    await deal({ daily: nightly });
    const theirs = await handOver();
    await go();
    expect(stored()).toEqual(theirs);
    expect(serverSyncs).toEqual([]);
  });

  // What leaving costs. The streaks in the store are the newcomer's by now,
  // and this battle ends neither: the question named them as lost.
  describe('and the leave question', () => {
    const asked = () => container.querySelector('[role="dialog"][aria-labelledby="leave-battle-title"]');
    const saysItIsFree = () => {
      expect(asked().querySelector('#leave-battle-title').textContent).toBe('Leave this battle?');
      expect(asked().querySelector('#leave-battle-body').textContent)
        .toBe(leaveBody({ stranded: true }).map((part) => part.text).join(''));
      expect(asked().textContent).not.toMatch(/streak|loss|concede/i);
      expect(button('Leave — costs nothing')).toBeTruthy();
    };

    it.each([
      ['← Menu', () => button('← Menu')],
      ['Concede', () => container.querySelector('button[title="Concede"]')],
    ])('says it costs nothing when %s asks', async (_what, control) => {
      await deal({ daily: nightly });
      await press(control());
      // The control: while the battle is still its own account's.
      expect(asked().textContent).toMatch(/It counts as a loss, and your 3-win streak and your 2-night Nightly streak end here/);
      await press(button('Keep playing'));

      const theirs = await handOver();
      await press(control());
      saysItIsFree();
      await confirmLeave();
      expect(container.textContent).toBe('Menu');
      expect(panel()).toBeNull();
      expect(stored()).toEqual(theirs);
    });

    it('changes what it says when the save changes hands behind it', async () => {
      await deal({ daily: nightly });
      await press(button('← Menu'));
      await handOver();
      saysItIsFree();
    });
  });

  // No save has the result, so there is no result to show.
  it('leaves the board, with no Defeat, when the battle is then lost', async () => {
    await deal({ daily: nightly });
    const theirs = await handOver();
    await concede();
    expect(panel()).toBeNull();
    expect(left).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('Menu');
    expect(stored()).toEqual(theirs);
    expect(serverSyncs).toEqual([]);
  });

  it('leaves the board, with no Victory, when the battle is then won', { timeout: 30_000 }, async () => {
    await deal({ daily: shortNight });
    await readyToWin();
    const theirs = await handOver();
    await swing();
    await waitFor(() => left.mock.calls.length > 0 || panel(), 'the battle never ended');
    expect(panel()).toBeNull();
    expect(left).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('Menu');
    expect(stored()).toEqual(theirs);
    expect(serverSyncs).toEqual([]);
  });

  // The control for the one above: the same win, on a save still its own.
  it('books the same win once, with its Nightly, when the save is still its own', { timeout: 30_000 }, async () => {
    await deal({ daily: shortNight });
    await readyToWin();
    await hideTab();
    await lookBack();
    await swing();
    await waitFor(panel, 'the battle never ended');
    expect(panel().getAttribute('aria-label')).toBe('Victory');
    expect(stored()).toMatchObject({
      ownerUserId: 'account-x', totalBattles: 10, totalWins: 10, currentWinStreak: 4,
      dailyKey: TONIGHT, dailyResult: 'win', dailyStreak: 3,
    });
    await waitFor(
      () => serverSyncs.some(([name]) => name === 'syncBattleResult'),
      'the win was never reported',
    );
    expect(serverSyncs.map(([name, ...args]) => [name, args.at(-1)]).sort()).toEqual([
      ['syncBattleResult', 'account-x'], ['syncPlayerLevel', 'account-x'],
    ]);
    expect(left).not.toHaveBeenCalled();
  });

  // Chuck's queued attacks still land in a tab in the background, and can end
  // the battle there. Nothing has re-read the save, so this tab's copy is the
  // old account's, and one write of it would replace the newcomer's whole
  // save. (Conceded here, for a finish that can be asked for.)
  it('writes nothing over the newcomer\'s save when the battle ends in the background', async () => {
    await deal();
    await hideTab();
    const theirs = await signInElsewhere('account-y');
    expect(useGameStore.getState().ownerUserId).toBe('account-x');
    await concede();
    expect(stored()).toEqual(theirs);
    expect(panel()).toBeNull();
    expect(left).toHaveBeenCalledTimes(1);
    expect(serverSyncs).toEqual([]);
  });

  // The same finish with nobody else signed in: booked, on top of what the
  // other tab earned meanwhile.
  it('books a battle that ends in the background on top of what another tab has earned since', async () => {
    await deal();
    await hideTab();
    const since = await signInElsewhere('account-x');
    expect(since).toMatchObject({ ownerUserId: 'account-x', totalBattles: 10, totalWins: 10 });
    await concede();
    expect(stored()).toMatchObject({
      ownerUserId: 'account-x', totalBattles: 11, totalWins: 10, totalLosses: 1, currentWinStreak: 0,
    });
    expect(panel()).not.toBeNull();
  });

  // The ladder takes its own result, from whoever is signed in.
  it.each([
    ['left', async () => {
      await press(button('← Menu'));
      await confirmLeave();
    }],
    ['lost', concede],
  ])('reports no ladder result under the newcomer\'s name when a brawl is %s', async (_how, end) => {
    const onSettled = vi.fn();
    await deal({
      brawl: { matchId: 'match-1', rivalName: 'Ada', label: 'Saved deck', cards: pushovers, faceHp: 5, onSettled },
    });
    const theirs = await handOver();
    await end();
    expect(onSettled).not.toHaveBeenCalled();
    expect(container.textContent).toBe('Menu');
    expect(stored()).toEqual(theirs);
  });

  // The first-fight lesson is the save's to remember, and the newcomer has
  // not had it.
  it('does not mark the first-fight lesson as had on the newcomer\'s save', async () => {
    useGameStore.setState({ firstFightSeen: false, totalBattles: 0, totalWins: 0 });
    await deal();
    expect(container.querySelector('[data-coach]')).not.toBeNull();
    const theirs = await handOver();
    expect(theirs.firstFightSeen).toBe(false);
    await press(container.querySelector('[aria-label="Send the coach home for good"]'));
    expect(container.querySelector('[data-coach]')).toBeNull();
    expect(stored()).toEqual(theirs);
  });

  // A walk-away booked while the save was still its own account's, whose page
  // then comes back from the back/forward cache on a device that is not.
  it('shows the newcomer no Defeat for a walk-away its own account was charged for', async () => {
    await deal();
    await hideTab();
    act(() => { window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })); });
    expect(stored()).toMatchObject({ ownerUserId: 'account-x', totalBattles: 10, totalLosses: 1 });
    const theirs = await signInElsewhere('account-y');
    await lookBack();
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    expect(panel()).toBeNull();
    expect(left).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual(theirs);
  });

  // Play Again deals a new game, from the save there is now.
  it('gives Play Again\'s game to the account whose save it is dealt from', async () => {
    await deal();
    await concede();
    expect(stored()).toMatchObject({ ownerUserId: 'account-x', totalBattles: 10, totalLosses: 1 });
    const theirs = await handOver();
    serverSyncs.length = 0;

    await press(button('Play Again'));
    if (button('Keep hand')) await press(button('Keep hand'));
    await concede();
    expect(panel()).not.toBeNull();
    expect(stored()).toMatchObject({
      ownerUserId: 'account-y', totalBattles: theirs.totalBattles + 1, totalLosses: 1, totalWins: theirs.totalWins,
    });
    await waitFor(
      () => serverSyncs.some(([name]) => name === 'syncBattleResult'),
      'Play Again never reported',
    );
    expect(serverSyncs.map(([name, ...args]) => [name, args.at(-1)]).sort()).toEqual([
      ['syncBattleResult', 'account-y'], ['syncPlayerLevel', 'account-y'],
    ]);
    expect(left).not.toHaveBeenCalled();
  });

  // A save nobody owned is kept by the first account to sign in (bindToUser),
  // so its battle is that account's: the same save, now with a name on it.
  describe('and a save that had no owner', () => {
    beforeEach(() => { useGameStore.setState({ ownerUserId: null }); });

    it.each([
      ['closed in the background', async () => {
        act(() => { window.dispatchEvent(new Event('pagehide')); });
      }],
      ['closed in the background after a glance', async () => {
        await lookBack();
        await hideTab();
        act(() => { window.dispatchEvent(new Event('pagehide')); });
      }],
      ['left', async () => {
        await lookBack();
        await press(button('← Menu'));
        await confirmLeave();
      }],
      ['lost', async () => {
        await lookBack();
        await concede();
        expect(panel()).not.toBeNull();
      }],
    ])('books the battle once for the account that has claimed it when it is %s', async (_how, end) => {
      await deal();
      await hideTab();
      const claimed = await signInElsewhere('account-x');
      expect(claimed).toMatchObject({ ownerUserId: 'account-x', totalBattles: 10, totalWins: 10 });
      await end();
      expect(stored()).toMatchObject({
        ownerUserId: 'account-x', totalBattles: 11, totalWins: 10, totalLosses: 1, currentWinStreak: 0,
      });
      await waitFor(
        () => serverSyncs.some(([name]) => name === 'syncBattleResult'),
        'the claimed save never reported',
      );
      expect(serverSyncs.map(([name, ...args]) => [name, args.at(-1)]).sort()).toEqual([
        ['syncBattleResult', 'account-x'], ['syncPlayerLevel', 'account-x'],
      ]);
    });

    // Except the guest's practice hand, given up because the account exists
    // now: it starts without a loss.
    it('books no loss for a practice hand closed after its guest has signed up', async () => {
      await deal({ practice: true });
      await hideTab();
      const claimed = await signInElsewhere('account-x');
      act(() => { window.dispatchEvent(new Event('pagehide')); });
      expect(stored()).toEqual(claimed);
      expect(serverSyncs).toEqual([]);
    });
  });
});
