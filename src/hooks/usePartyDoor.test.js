import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGameStore } from '@/stores/gameStore';
import { PARTY_DOOR_COINS, parsePartyDoor } from '@/lib/partyDoor';
import {
  PARTY_READ_MS, partyDoorOwed, refreshPartyDoor, resetPartyDoorForTests, settlePartyClaim,
  subscribePartyDoor,
} from './usePartyDoor';

const { fetchPartyDoor } = vi.hoisted(() => ({ fetchPartyDoor: vi.fn() }));

vi.mock('@/utils/supabaseClient', () => ({
  fetchPartyDoor: (...args) => fetchPartyDoor(...args),
  claimPartyDoorRpc: vi.fn(),
}));

const parsed = (date, opened = []) => parsePartyDoor({
  ok: true,
  open: true,
  season_id: 'naughty-list',
  door_date: date,
  night: 5,
  nights: 37,
  coins: PARTY_DOOR_COINS,
  purse: opened.length * PARTY_DOOR_COINS,
  opened,
});

describe('the party door, per account', () => {
  beforeEach(() => {
    resetPartyDoorForTests();
    fetchPartyDoor.mockReset();
    useGameStore.setState({ ownerUserId: 'account-a', coins: 500, lastSyncedPartyCoins: 0 });
  });

  it('does not publish one account\'s door onto the next account', async () => {
    let resolveA;
    fetchPartyDoor.mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve; }));
    const seen = [];
    const unsub = subscribePartyDoor((door, uid) => seen.push([uid, door?.doorDate ?? null]));
    const pending = refreshPartyDoor('account-a');
    useGameStore.setState({ ownerUserId: 'account-b' });
    resolveA(parsed('2026-12-05', ['2026-12-05']));
    await expect(pending).resolves.toBeNull();
    expect(seen).toEqual([]);
    expect(useGameStore.getState().coins).toBe(500);

    fetchPartyDoor.mockResolvedValueOnce(parsed('2026-12-05', []));
    const door = await refreshPartyDoor('account-b');
    expect(door.doorDate).toBe('2026-12-05');
    expect(door.claimed).toBe(false);
    expect(seen).toEqual([['account-b', '2026-12-05']]);
    unsub();
  });

  it('shares one read for the account that asked, and not with another', async () => {
    let resolveA;
    fetchPartyDoor.mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve; }));
    const first = refreshPartyDoor('account-a');
    const second = refreshPartyDoor('account-a');
    expect(second).toBe(first);
    expect(fetchPartyDoor).toHaveBeenCalledTimes(1);
    fetchPartyDoor.mockResolvedValueOnce(parsed('2026-12-05', []));
    const other = refreshPartyDoor('account-b');
    expect(other).not.toBe(first);
    resolveA(parsed('2026-12-04', ['2026-12-04']));
    await expect(first).resolves.toMatchObject({ doorDate: '2026-12-04' });
    useGameStore.setState({ ownerUserId: 'account-b' });
    await expect(other).resolves.toBeNull();
  });

  it('credits a claim only for the account that started it', () => {
    const next = parsed('2026-12-05', ['2026-12-05']);
    expect(settlePartyClaim({ next, uid: 'account-b' })).toBeNull();
    expect(useGameStore.getState().coins).toBe(500);
    const line = settlePartyClaim({ next, uid: 'account-a' });
    expect(line).toContain(String(PARTY_DOOR_COINS));
    expect(useGameStore.getState().coins).toBe(500 + PARTY_DOOR_COINS);
    expect(useGameStore.getState().lastSyncedPartyCoins).toBe(PARTY_DOOR_COINS);
    useGameStore.setState({ ownerUserId: 'account-b', coins: 500, lastSyncedPartyCoins: 0 });
    expect(settlePartyClaim({ next: null, uid: 'account-a' })).toBeNull();
    expect(useGameStore.getState().coins).toBe(500);
  });
});

describe('the party door, when the house does not answer', () => {
  beforeEach(() => {
    resetPartyDoorForTests();
    fetchPartyDoor.mockReset();
    useGameStore.setState({ ownerUserId: 'account-a', coins: 500, lastSyncedPartyCoins: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the door it has when a read fails, and owes the account a read', async () => {
    const seen = [];
    const unsub = subscribePartyDoor((door, uid) => seen.push([uid, door?.doorDate ?? null]));
    fetchPartyDoor.mockResolvedValueOnce(parsed('2026-12-05'));
    await refreshPartyDoor('account-a');
    expect(partyDoorOwed('account-a')).toBe(false);

    fetchPartyDoor.mockRejectedValueOnce(new Error('Party door: TypeError: Failed to fetch'));
    await expect(refreshPartyDoor('account-a')).rejects.toThrow('Failed to fetch');
    // Nothing published over the door on screen: a blip is not "no door".
    expect(seen).toEqual([['account-a', '2026-12-05']]);
    expect(partyDoorOwed('account-a')).toBe(true);
    expect(partyDoorOwed('account-b')).toBe(false);

    fetchPartyDoor.mockResolvedValueOnce(parsed('2026-12-05', ['2026-12-05']));
    await refreshPartyDoor('account-a');
    expect(partyDoorOwed('account-a')).toBe(false);
    expect(seen).toEqual([['account-a', '2026-12-05'], ['account-a', '2026-12-05']]);
    // A read publishes; only a claim or the sign-in's reconcile credits.
    expect(useGameStore.getState().coins).toBe(500);
    unsub();
  });

  it('does not owe a read to an account that has signed out', async () => {
    let rejectA;
    fetchPartyDoor.mockImplementationOnce(() => new Promise((_, reject) => { rejectA = reject; }));
    const pending = refreshPartyDoor('account-a');
    useGameStore.setState({ ownerUserId: 'account-b' });
    rejectA(new Error('Party door: no answer'));
    await expect(pending).rejects.toThrow();
    expect(partyDoorOwed('account-a')).toBe(false);
  });

  it('gives up on a read that never answers, so the next ask is a new request', async () => {
    vi.useFakeTimers();
    fetchPartyDoor.mockImplementationOnce(() => new Promise(() => {}));
    const hung = refreshPartyDoor('account-a');
    const settled = hung.catch((err) => err);
    expect(refreshPartyDoor('account-a')).toBe(hung);
    await vi.advanceTimersByTimeAsync(PARTY_READ_MS);
    expect(await settled).toMatchObject({ code: 'timeout' });
    expect(partyDoorOwed('account-a')).toBe(true);

    fetchPartyDoor.mockResolvedValueOnce(parsed('2026-12-05'));
    await expect(refreshPartyDoor('account-a')).resolves.toMatchObject({ doorDate: '2026-12-05' });
    expect(fetchPartyDoor).toHaveBeenCalledTimes(2);
  });

  it('asks again at Brisbane midnight, and the read from last night cannot cover tonight', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T13:59:59.000Z'));
    let resolveLastNight;
    fetchPartyDoor.mockImplementationOnce(() => new Promise((resolve) => { resolveLastNight = resolve; }));
    const lastNight = refreshPartyDoor('account-a');
    vi.setSystemTime(new Date('2026-12-05T14:00:01.000Z'));
    let resolveTonight;
    fetchPartyDoor.mockImplementationOnce(() => new Promise((resolve) => { resolveTonight = resolve; }));
    const tonight = refreshPartyDoor('account-a');
    expect(tonight).not.toBe(lastNight);
    // A second ask after midnight shares tonight's read.
    expect(refreshPartyDoor('account-a')).toBe(tonight);
    expect(fetchPartyDoor).toHaveBeenCalledTimes(2);

    const seen = [];
    const unsub = subscribePartyDoor((door) => seen.push(door?.doorDate ?? null));
    resolveTonight(parsed('2026-12-06'));
    await expect(tonight).resolves.toMatchObject({ doorDate: '2026-12-06' });
    resolveLastNight(parsed('2026-12-05', ['2026-12-05']));
    await expect(lastNight).resolves.toBeNull();
    expect(seen).toEqual(['2026-12-06']);
    unsub();
  });

  it("pays a claim from last night without covering tonight's door", async () => {
    const seen = [];
    fetchPartyDoor.mockResolvedValueOnce(parsed('2026-12-06'));
    await refreshPartyDoor('account-a');
    const unsub = subscribePartyDoor((door) => seen.push(door?.doorDate ?? null));
    const line = settlePartyClaim({ next: parsed('2026-12-05', ['2026-12-05']), uid: 'account-a' });
    expect(line).toContain(String(PARTY_DOOR_COINS));
    expect(useGameStore.getState().coins).toBe(500 + PARTY_DOOR_COINS);
    expect(seen).toEqual([]);
    unsub();
  });
});
