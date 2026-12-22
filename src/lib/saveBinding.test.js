import { describe, it, expect, beforeEach } from 'vitest';
import { useGameStore } from '@/stores/gameStore';
import { bindSaveToUser, rehydrateSave } from './saveBinding';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const STORAGE_KEY = 'terrible-teddies-storage';
const get = () => useGameStore.getState();

// What another tab of this browser leaves in the one device-wide key: the
// persist middleware writes the whole save there on every change, so a save
// another tab made is just a different blob at that key.
const otherTabWrites = (patch) => {
  const { version } = useGameStore.persist.getOptions();
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    state: { ...useGameStore.getInitialState(), ...patch },
    version,
  }));
};
const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY)).state;
const parked = (uid) => JSON.parse(localStorage.getItem(`terrible-teddies-parked:${uid}`));

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
});

describe('binding the device\'s save to an account, with two tabs open', () => {
  // supabase-js broadcasts an account switch to every tab, so each runs the
  // bind. The first restores the account's parked save and takes it off the
  // shelf; the second, still holding the previous account's save in memory,
  // wiped the store for the newcomer and wrote a fresh save over the very
  // entry the first had just restored, losing what the account had never
  // sent (paid items included) with no backup left.
  it('takes the save storage already holds for this account, and wipes nothing', () => {
    useGameStore.setState({ ownerUserId: B, level: 3 }); // this tab's memory, from before the switch
    otherTabWrites({ ownerUserId: A, level: 8, hasBattlePassPremium: true }); // the other tab has bound A

    bindSaveToUser(A);

    expect(get().ownerUserId).toBe(A);
    expect(get().level).toBe(8);
    expect(get().hasBattlePassPremium).toBe(true);
    expect(stored()).toMatchObject({ ownerUserId: A, level: 8, hasBattlePassPremium: true });
    // B's stale snapshot is not a save to keep: it was never what storage held.
    expect(parked(B)).toBeNull();
  });

  it('parks the save the device really holds for the account it replaces, not this tab\'s older copy', () => {
    useGameStore.setState({ ownerUserId: A, level: 2 }); // this tab, before it was left in the background
    otherTabWrites({ ownerUserId: A, level: 9, coins: 777 }); // another tab played on

    bindSaveToUser(B);

    expect(get().ownerUserId).toBe(B);
    expect(get().level).toBe(1); // B does not inherit A's save
    expect(parked(A).save).toMatchObject({ level: 9, coins: 777 });
  });

  it('is still synchronous, and leaves the state alone when storage holds what this tab wrote', () => {
    useGameStore.setState({ ownerUserId: A, level: 4, currentDeck: [1, 2, 3, 4, 5] });
    const before = get();
    const deck = before.currentDeck;

    const returned = bindSaveToUser(A);

    expect(returned).toBeUndefined(); // not a promise: App binds before anything else in its session effect
    // persist's re-read replaces every array with a parsed copy, which
    // re-renders every subscriber, and bindSaveToUser runs on every token
    // refresh and every return to the tab.
    expect(get()).toBe(before);
    expect(get().currentDeck).toBe(deck);
  });

  it('still parks and restores a save across a switch when the tab is up to date', () => {
    useGameStore.setState({ ownerUserId: A, level: 8, coins: 4000 }); // never reached the account
    bindSaveToUser(B);
    expect(get().level).toBe(1);
    useGameStore.setState({ level: 2 });

    bindSaveToUser(A);

    expect(get().ownerUserId).toBe(A);
    expect(get().level).toBe(8);
    expect(get().coins).toBe(4000);
    expect(parked(A)).toBeNull(); // consumed once
  });
});

describe('rehydrateSave', () => {
  it('replaces the state when another tab has written a different save', () => {
    useGameStore.setState({ ownerUserId: A, coins: 10 });
    otherTabWrites({ ownerUserId: A, coins: 4242 });
    rehydrateSave();
    expect(get().coins).toBe(4242);
  });

  it('does nothing when storage holds exactly this tab\'s save', () => {
    useGameStore.setState({ ownerUserId: A, coins: 10 });
    const before = get();
    rehydrateSave();
    expect(get()).toBe(before);
  });

  it('does not throw with nothing in storage', () => {
    localStorage.removeItem(STORAGE_KEY);
    expect(() => rehydrateSave()).not.toThrow();
    expect(get().ownerUserId).toBeNull();
  });
});
