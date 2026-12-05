import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useGameStore } from '@/stores/gameStore';
import { PARTY_DOOR_COINS, brisbaneDate, parsePartyDoor, shiftIsoDate } from '@/lib/partyDoor';
import {
  partyDoorNeedsRetry, publishPartyDoor, refreshPartyDoor, resetPartyDoorForTests,
  settlePartyClaim, subscribePartyDoor,
} from './usePartyDoor';

const { fetchPartyDoor, sessionUserId } = vi.hoisted(() => ({
  fetchPartyDoor: vi.fn(),
  sessionUserId: vi.fn(),
}));

vi.mock('@/utils/supabaseClient', () => ({
  fetchPartyDoor: (...args) => fetchPartyDoor(...args),
  claimPartyDoorRpc: vi.fn(),
  sessionUserId: (...args) => sessionUserId(...args),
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
    sessionUserId.mockReset();
    sessionUserId.mockResolvedValue('account-a');
    useGameStore.setState({ ownerUserId: 'account-a', coins: 500, lastSyncedPartyCoins: 0 });
  });

  // The session check is the first await, so the fetch has to have started
  // before the store is pointed at someone else.
  const untilFetched = () => new Promise((resolve) => {
    fetchPartyDoor.mockImplementationOnce(() => new Promise((done) => {
      resolve(done);
    }));
  });

  it('does not publish one account\'s door onto the next account', async () => {
    const started = untilFetched();
    const seen = [];
    const unsub = subscribePartyDoor((door, uid) => seen.push([uid, door?.doorDate ?? null]));
    const pending = refreshPartyDoor('account-a');
    const resolveA = await started;
    useGameStore.setState({ ownerUserId: 'account-b' });
    resolveA(parsed('2026-12-05', ['2026-12-05']));
    await expect(pending).resolves.toBeNull();
    expect(seen).toEqual([]);
    expect(useGameStore.getState().coins).toBe(500);

    sessionUserId.mockResolvedValue('account-b');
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
    await vi.waitFor(() => expect(fetchPartyDoor).toHaveBeenCalledTimes(1));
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

  it('drops a door read that a newer one for the same account has overtaken', async () => {
    const started = untilFetched();
    const seen = [];
    const unsub = subscribePartyDoor((door) => seen.push(door?.doorDate ?? null));
    const older = refreshPartyDoor('account-a');
    const resolveOlder = await started;
    fetchPartyDoor.mockResolvedValueOnce(parsed('2026-12-05', []));
    const newer = await refreshPartyDoor('account-a', { fresh: true });
    expect(newer.doorDate).toBe('2026-12-05');
    resolveOlder(parsed('2026-12-04', ['2026-12-04']));
    await expect(older).resolves.toBeNull();
    expect(seen).toEqual(['2026-12-05']);
    unsub();
  });

  it('keeps the last good door when a read fails, and asks again', async () => {
    const today = brisbaneDate();
    const seen = [];
    const unsub = subscribePartyDoor((door) => seen.push(door?.doorDate ?? null));
    fetchPartyDoor.mockResolvedValueOnce(parsed(today, []));
    await refreshPartyDoor('account-a');
    fetchPartyDoor.mockRejectedValueOnce(new Error('offline'));
    await expect(refreshPartyDoor('account-a', { fresh: true })).rejects.toThrow('offline');
    expect(seen).toEqual([today]);
    expect(partyDoorNeedsRetry(today)).toBe(true);
    fetchPartyDoor.mockResolvedValueOnce(parsed(today, [today]));
    const door = await refreshPartyDoor('account-a', { fresh: true });
    expect(door.claimed).toBe(true);
    expect(partyDoorNeedsRetry(today)).toBe(false);
    expect(useGameStore.getState().coins).toBe(500 + PARTY_DOOR_COINS);
    expect(seen).toEqual([today, today]);
    unsub();
  });

  it('does not let a claim from the previous night cover tonight', async () => {
    const today = brisbaneDate();
    const yesterday = shiftIsoDate(today, -1);
    const seen = [];
    const unsub = subscribePartyDoor((door) => seen.push(door?.doorDate ?? null));
    fetchPartyDoor.mockResolvedValueOnce(parsed(today, []));
    await refreshPartyDoor('account-a');
    expect(settlePartyClaim({ next: parsed(yesterday, [yesterday]), uid: 'account-a' })).toBeNull();
    expect(seen).toEqual([today]);
    unsub();
  });

  it('treats a session that is not this account as a failed read', async () => {
    sessionUserId.mockResolvedValue('someone-else');
    await expect(refreshPartyDoor('account-a')).resolves.toBeNull();
    expect(partyDoorNeedsRetry(brisbaneDate())).toBe(true);
  });

  it('credits a purse a refresh found, and a one-argument publish stays on this account', () => {
    const seen = [];
    const unsub = subscribePartyDoor((door, uid) => seen.push([uid, door?.doorDate ?? null]));
    publishPartyDoor(parsed('2026-12-05', []));
    expect(seen).toEqual([['account-a', '2026-12-05']]);
    unsub();
  });
});
