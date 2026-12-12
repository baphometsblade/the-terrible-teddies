import { beforeEach, describe, it, expect, vi } from 'vitest';

// settlePendingPurchase (where owedLine lives) reads the real client at import.
vi.mock('@/utils/supabaseClient', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
  fetchServerGemBalance: async () => null,
}));
vi.mock('@/components/ui/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));

const { applyServerGems, applyPartyDoor } = await import('./applyServerBalances');
const { useGameStore } = await import('@/stores/gameStore');
const { PARTY_DOOR_COINS } = await import('@/lib/partyDoor');

const UID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STORAGE_KEY = 'terrible-teddies-storage';
const get = () => useGameStore.getState();

// What another tab of this browser has written since this one last did: the
// persist middleware writes the whole save under one key on every change.
const otherTabWrites = (patch) => {
  const { version } = useGameStore.persist.getOptions();
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    state: { ...JSON.parse(localStorage.getItem(STORAGE_KEY)).state, ...patch },
    version,
  }));
};
const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY)).state;

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ ownerUserId: UID });
});

describe('a gem balance the server answers while another tab has moved on', () => {
  // The reply lands in a tab that went to the background while the request
  // was out. Its store still holds the snapshot from before; the credit wrote
  // that snapshot over the save the other tab had just made.
  it('credits on top of the other tab\'s save, and does not write the old one over it', () => {
    useGameStore.setState({ level: 2, gems: 10 }); // this tab's snapshot, from before
    otherTabWrites({ level: 6, hasBattlePassPremium: true, gems: 10, coins: 4321 }); // the tab in front played on

    const result = applyServerGems(UID, 500);

    expect(result.credited).toBe(500);
    expect(stored()).toMatchObject({ level: 6, hasBattlePassPremium: true, coins: 4321, gems: 510, lastSyncedServerGems: 500 });
    expect(get()).toMatchObject({ level: 6, hasBattlePassPremium: true, gems: 510 });
  });

  it('adds nothing when the other tab has already credited that balance', () => {
    useGameStore.setState({ level: 2 });
    otherTabWrites({ level: 6, gems: 510, lastSyncedServerGems: 500 }); // its own reply landed first

    expect(applyServerGems(UID, 500)).toEqual({ credited: 0, owed: null });
    expect(stored()).toMatchObject({ level: 6, gems: 510 });
  });

  it('answers for the account it was read for: a balance for another account is dropped', () => {
    useGameStore.setState({ level: 2 });
    otherTabWrites({ level: 6 });

    expect(applyServerGems('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 500)).toEqual({ credited: 0, owed: null });
    expect(get().gems).toBe(10);
    expect(get().lastSyncedServerGems).toBe(0);
  });
});

describe('a gem balance on a save that is up to date', () => {
  it('leaves the state and its arrays alone when there is nothing to credit', () => {
    useGameStore.setState({ lastSyncedServerGems: 500, currentDeck: [1, 2, 3, 4, 5] });
    const before = get();
    const deck = before.currentDeck;

    expect(applyServerGems(UID, 500)).toEqual({ credited: 0, owed: null });
    expect(get()).toBe(before);
    expect(get().currentDeck).toBe(deck);
  });

  it('reports the gems it credited, and the rise of the mark', () => {
    expect(applyServerGems(UID, 550)).toEqual({ credited: 550, owed: null });
    expect(get()).toMatchObject({ gems: 560, lastSyncedServerGems: 550 });
  });

  // reconcileServerGems pays gems owed first; the caller that announces the
  // credit has to say so, or "500 gems added" sits over a counter that moved by 10.
  it('says how much of the credit paid gems owed after a reversed payment', () => {
    useGameStore.setState({ gems: 0, gemDebt: 490 });
    const result = applyServerGems(UID, 500);
    expect(result.credited).toBe(500);
    expect(result.owed).toBe('490 of them paid what was owed after a reversed payment, and 10 went to your balance.');
    expect(get()).toMatchObject({ gems: 10, gemDebt: 0 });
  });

  it('ignores a balance that is not a number', () => {
    expect(applyServerGems(UID, null)).toEqual({ credited: 0, owed: null });
    expect(applyServerGems(UID, Number.NaN)).toEqual({ credited: 0, owed: null });
    expect(get().lastSyncedServerGems).toBe(0);
  });
});

describe('the party door\'s purse while another tab has moved on', () => {
  it('credits on top of the other tab\'s save, and does not write the old one over it', () => {
    useGameStore.setState({ level: 2 });
    otherTabWrites({ level: 6, hasBattlePassPremium: true });

    applyPartyDoor(UID, PARTY_DOOR_COINS * 2);

    expect(stored()).toMatchObject({
      level: 6, hasBattlePassPremium: true, lastSyncedPartyCoins: PARTY_DOOR_COINS * 2, coins: 500 + PARTY_DOOR_COINS * 2,
    });
  });

  it('credits nothing for a purse that is not a whole number of doors', () => {
    applyPartyDoor(UID, PARTY_DOOR_COINS + 1);
    expect(get().lastSyncedPartyCoins).toBe(0);
    expect(get().coins).toBe(500);
  });
});
