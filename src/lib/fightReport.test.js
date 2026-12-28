import { beforeEach, describe, expect, it, vi } from 'vitest';

const books = vi.hoisted(() => ({ battles: 0, writes: true, profile: true }));
vi.mock('@/utils/supabaseClient', () => ({
  fetchPlayerProfile: async () => (books.profile ? { total_battles: books.battles } : null),
  syncBattleResult: async () => {
    if (books.writes) books.battles += 1;
    return true;
  },
}));

import {
  PENDING_BATTLE_SYNC_KEY, readPendingBattleSyncs, rememberPendingBattleSync,
} from './pendingBattleSync';
import { deliverPendingReport, flushPendingReports, reportAccountFight } from './fightReport';

describe('fight report delivery', () => {
  beforeEach(() => {
    localStorage.clear();
    books.battles = 4;
    books.writes = true;
    books.profile = true;
  });

  it('acks only after total_battles rises', async () => {
    const row = rememberPendingBattleSync({
      fightId: 'a', won: true, damageDealt: 3, healingDone: 0, coinsEarned: 30,
      owner: 'anna', battlesBefore: 4,
    });
    await expect(deliverPendingReport(row)).resolves.toBe(true);
    expect(readPendingBattleSyncs()).toEqual([]);
    expect(books.battles).toBe(5);
  });

  it('keeps the report when the RPC succeeds and the books do not move', async () => {
    books.writes = false;
    const row = rememberPendingBattleSync({
      fightId: 'a', won: true, damageDealt: 3, healingDone: 0, coinsEarned: 30,
      owner: 'anna', battlesBefore: 4,
    });
    await expect(deliverPendingReport(row)).resolves.toBe(false);
    expect(readPendingBattleSyncs()).toMatchObject([{ fightId: 'a' }]);
    expect(localStorage.getItem(PENDING_BATTLE_SYNC_KEY)).toBeTruthy();
  });

  it('does not send again when the books already rose', async () => {
    books.battles = 5;
    const row = rememberPendingBattleSync({
      fightId: 'a', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5,
      owner: 'anna', battlesBefore: 4,
    });
    await expect(deliverPendingReport(row, { retry: true })).resolves.toBe(true);
    expect(books.battles).toBe(5);
    expect(readPendingBattleSyncs()).toEqual([]);
  });

  it('clears a verified fight on RPC success without waiting on the ranking write', async () => {
    books.writes = false;
    await expect(reportAccountFight({
      fightId: 'v', won: true, damageDealt: 8, healingDone: 0, coinsEarned: 30,
      owner: 'anna', verified: true,
    })).resolves.toBe(true);
    expect(readPendingBattleSyncs()).toEqual([]);
    expect(books.battles).toBe(4);
  });

  it('opens an unlocked ticket before flushing a recovered board-dealt report', async () => {
    rememberPendingBattleSync({
      fightId: 'recovered', won: true, damageDealt: 7, healingDone: 0, coinsEarned: 30,
      owner: 'anna', battlesBefore: 4,
    });
    const openTicket = vi.fn(async () => ({ ticket_id: 'plain' }));
    await flushPendingReports('anna', { openTicket });
    expect(openTicket).toHaveBeenCalledTimes(1);
    expect(readPendingBattleSyncs()).toEqual([]);
  });

  it('leaves another account\'s report alone', async () => {
    rememberPendingBattleSync({
      fightId: 'berts', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5,
      owner: 'bert', battlesBefore: 1,
    });
    await flushPendingReports('anna');
    expect(readPendingBattleSyncs()).toMatchObject([{ fightId: 'berts' }]);
  });
});
