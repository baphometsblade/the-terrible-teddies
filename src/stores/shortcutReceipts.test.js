import { beforeEach, describe, expect, it, vi } from 'vitest';

// The server's answer to a shortcut reaches the store through syncConvenience;
// gameStore.test.js hands adoptConvenienceReceipt its answers directly, and
// this file pins the wiring in front of it: that each way of buying asks the
// server (or, for Binder space with the pool short, does not), and that the
// answer it gets is read for the account that made the charge.
vi.mock('@/lib/packSync', async (importOriginal) => ({
  ...(await importOriginal()),
  syncConvenience: vi.fn(() => Promise.resolve(null)),
}));

import { useGameStore } from './gameStore';
import { syncConvenience } from '@/lib/packSync';

const get = () => useGameStore.getState();
// Past every promise the store chains on the answer.
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  vi.mocked(syncConvenience).mockReset();
  vi.mocked(syncConvenience).mockImplementation(() => Promise.resolve(null));
});

describe('a shortcut and the server\'s answer to it', () => {
  it('hands the quote back when the account already holds the unlock', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 0 });
    vi.mocked(syncConvenience).mockResolvedValueOnce({ ok: true, owned: true });
    expect(get().buyConvenience('deck_slots')).toEqual({ ok: true });
    // Charged at once, as before: the answer is not waited for.
    expect([get().gems, get().decksUnlocked, get().pendingGemCharges]).toEqual([460, true, [40]]);
    await settle();
    expect([get().gems, get().decksUnlocked, get().pendingGemCharges]).toEqual([500, true, []]);
    expect(syncConvenience).toHaveBeenCalledTimes(1);
    expect(vi.mocked(syncConvenience).mock.calls[0][1]).toBe('deck_slots');
  });

  it('keeps the spend when the pool could not pay, and forgets the pending charge', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 0 });
    vi.mocked(syncConvenience).mockResolvedValueOnce({ ok: false, short: true });
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    await settle();
    expect([get().gems, get().instantOpen, get().pendingGemCharges]).toEqual([420, true, []]);
  });

  it('reads a receipt against the pool: a purchase that landed in the gap is credited', async () => {
    useGameStore.setState({ gems: 100, gemDebt: 0, lastSyncedServerGems: 100 });
    vi.mocked(syncConvenience).mockResolvedValueOnce({ ok: true, replay: false, charged: 80, balance: 200 });
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    await settle();
    expect([get().gems, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([200, 200, []]);
  });

  it('leaves the answer unread when none comes', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 500 });
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    await settle();
    expect([get().gems, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([420, 500, [80]]);
  });

  // A sign-out and a sign-in on a shared device while the request is out: the
  // answer is the first account's pool, and the save in hand is the second's.
  it('drops an answer that arrives after the save has gone to another account', async () => {
    useGameStore.setState({ ownerUserId: 'u-a', gems: 500, gemDebt: 0, lastSyncedServerGems: 500 });
    let answer;
    vi.mocked(syncConvenience).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });

    get().bindToUser('u-b');
    const second = { gems: get().gems, mark: get().lastSyncedServerGems, pending: get().pendingGemCharges };
    expect(get().ownerUserId).toBe('u-b');

    answer({ ok: true, replay: false, charged: 80, balance: 9000 });
    await settle();
    expect({ gems: get().gems, mark: get().lastSyncedServerGems, pending: get().pendingGemCharges }).toEqual(second);
  });

  it('drops a walk skip\'s answer the same way', async () => {
    useGameStore.setState({
      ownerUserId: 'u-a', gems: 50, gemDebt: 0, lastSyncedServerGems: 500,
      crawlTimer: true, crawlGateUntil: Date.now() + 2.5 * HOUR,
    });
    let answer;
    vi.mocked(syncConvenience).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    expect(get().skipCrawlTimer()).toMatchObject({ ok: true });

    get().bindToUser('u-b');
    const second = { gems: get().gems, mark: get().lastSyncedServerGems, pending: get().pendingGemCharges };

    answer({ ok: true, replay: false, charged: 1, balance: 9000 });
    await settle();
    expect({ gems: get().gems, mark: get().lastSyncedServerGems, pending: get().pendingGemCharges }).toEqual(second);
  });
});

describe('Binder space with the purchased pool short', () => {
  it('is refused before the server is asked, and before any gem is taken', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 0 });
    expect(get().buyConvenience('storage')).toEqual({ ok: false, reason: 'pool' });
    await settle();
    expect(syncConvenience).not.toHaveBeenCalled();
    expect([get().gems, get().storageUnlocked, get().pendingGemCharges]).toEqual([500, false, []]);
  });

  it('is bought, and the server asked, once the pool covers it', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 60 });
    vi.mocked(syncConvenience).mockResolvedValueOnce({ ok: true, replay: false, charged: 60, balance: 0 });
    expect(get().buyConvenience('storage')).toEqual({ ok: true });
    await settle();
    expect(vi.mocked(syncConvenience).mock.calls[0][1]).toBe('storage');
    expect([get().gems, get().storageUnlocked, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([440, true, 0, []]);
  });
});
