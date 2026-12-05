import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useGameStore } from '@/stores/gameStore';
import { PARTY_DOOR_COINS, parsePartyDoor } from '@/lib/partyDoor';
import {
  refreshPartyDoor, resetPartyDoorForTests, settlePartyClaim, subscribePartyDoor,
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
