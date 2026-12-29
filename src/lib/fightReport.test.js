import { beforeEach, describe, expect, it, vi } from 'vitest';

const books = vi.hoisted(() => ({
  battles: 0, wins: 0, losses: 0, damage: 0, healing: 0,
  writes: true, profile: true, sends: 0, snapshotAtSend: null,
}));
vi.mock('@/utils/supabaseClient', () => ({
  fetchPlayerProfile: async () => (books.profile ? {
    total_battles: books.battles,
    total_wins: books.wins,
    total_losses: books.losses,
    total_damage_dealt: books.damage,
    total_healing_done: books.healing,
  } : null),
  syncBattleResult: async (won, damageDealt, healingDone) => {
    books.sends += 1;
    books.snapshotAtSend = JSON.parse(localStorage.getItem('terrible-teddies-pending-battle-sync') || 'null');
    if (books.writes) {
      books.battles += 1;
      if (won) books.wins += 1;
      else books.losses += 1;
      books.damage += damageDealt;
      books.healing += healingDone;
    }
    return true;
  },
}));

import {
  PENDING_BATTLE_SYNC_KEY, clearPendingBattleSync, readPendingBattleSyncs, rememberPendingBattleSync,
} from './pendingBattleSync';
import { booksMatchReport, deliverPendingReport, flushPendingReports, reportAccountFight } from './fightReport';

describe('fight report delivery', () => {
  beforeEach(() => {
    localStorage.clear();
    clearPendingBattleSync();
    books.battles = 4;
    books.wins = 2;
    books.losses = 2;
    books.damage = 10;
    books.healing = 1;
    books.writes = true;
    books.profile = true;
    books.sends = 0;
    books.snapshotAtSend = null;
  });

  it('acks only after this send moves the books', async () => {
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

  it('does not ack a rise from another fight before this report was sent', async () => {
    books.battles = 5;
    books.wins = 3;
    const row = rememberPendingBattleSync({
      fightId: 'a', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5,
      owner: 'anna', battlesBefore: 4,
    });
    await expect(deliverPendingReport(row, { retry: true })).resolves.toBe(true);
    expect(books.sends).toBe(1);
    expect(books.battles).toBe(6);
    expect(readPendingBattleSyncs()).toEqual([]);
  });

  it('writes the pre-send snapshot before the RPC, so a reload can see it', async () => {
    const row = rememberPendingBattleSync({
      fightId: 'a', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5,
      owner: 'anna', battlesBefore: 4,
    });
    books.writes = false;
    await deliverPendingReport(row);
    expect(books.snapshotAtSend?.rows?.[0]).toMatchObject({
      fightId: 'a', attempted: true,
      sentBooks: { battles: 4, wins: 2, losses: 2, damage: 10, healing: 1 },
    });
  });

  it('still sends a report the store would not keep', async () => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error('blocked'); };
    try {
      const held = rememberPendingBattleSync({
        fightId: 'a', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5,
        owner: 'anna', battlesBefore: 4,
      });
      await expect(deliverPendingReport(held)).resolves.toBe(true);
      expect(books.sends).toBe(1);
      expect(books.battles).toBe(5);
    } finally {
      Storage.prototype.setItem = setItem;
    }
  });

  it('does not send a fight another delivery already cleared', async () => {
    const held = rememberPendingBattleSync({
      fightId: 'a', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5,
      owner: 'anna', battlesBefore: 4,
    });
    await expect(deliverPendingReport(held)).resolves.toBe(true);
    expect(books.sends).toBe(1);
    await expect(deliverPendingReport(held)).resolves.toBe(true);
    expect(books.sends).toBe(1);
    expect(books.battles).toBe(5);
  });

  it('does not ack a rise whose damage is not exactly this fight', async () => {
    const before = { battles: 4, wins: 2, losses: 2, damage: 10, healing: 1 };
    const row = { won: false, damageDealt: 1, healingDone: 0 };
    expect(booksMatchReport(before, { ...before, battles: 5, losses: 3, damage: 11 }, row)).toBe(true);
    expect(booksMatchReport(before, { ...before, battles: 5, losses: 3, damage: 14 }, row)).toBe(false);
  });

  it('does not send again after a reload when the lost ack already wrote', async () => {
    rememberPendingBattleSync({
      fightId: 'a', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5,
      owner: 'anna', battlesBefore: 4,
    });
    const { markPendingAttempt } = await import('./pendingBattleSync');
    markPendingAttempt('a', { battles: 4, wins: 2, losses: 2, damage: 10, healing: 1 });
    books.battles = 5;
    books.losses = 3;
    books.damage = 11;
    // The caller still holds the row from before the send. Recovery must
    // read the stored snapshot, including when this is not marked a retry.
    await expect(deliverPendingReport({
      fightId: 'a', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5, owner: 'anna',
    })).resolves.toBe(true);
    expect(books.sends).toBe(0);
    expect(readPendingBattleSyncs()).toEqual([]);
  });

  it('does not send again when this attempt already wrote and the ack was lost', async () => {
    const row = rememberPendingBattleSync({
      fightId: 'a', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5,
      owner: 'anna', battlesBefore: 4, attempted: true,
      sentBooks: { battles: 4, wins: 2, losses: 2, damage: 10, healing: 1 },
    });
    books.battles = 5;
    books.losses = 3;
    books.damage = 11;
    await expect(deliverPendingReport(row, { retry: true })).resolves.toBe(true);
    expect(books.sends).toBe(0);
    expect(readPendingBattleSyncs()).toEqual([]);
  });

  it('does not resend when the books cannot be read after an attempt', async () => {
    const row = rememberPendingBattleSync({
      fightId: 'a', won: true, damageDealt: 3, healingDone: 0, coinsEarned: 30,
      owner: 'anna', attempted: true,
      sentBooks: { battles: 4, wins: 2, losses: 2, damage: 10, healing: 1 },
    });
    books.profile = false;
    await expect(deliverPendingReport(row, { retry: true })).resolves.toBe(false);
    expect(books.sends).toBe(0);
    expect(readPendingBattleSyncs()).toMatchObject([{ fightId: 'a' }]);
  });

  it('does not ack a foreign rise whose outcome is not this fight', async () => {
    const row = rememberPendingBattleSync({
      fightId: 'a', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5,
      owner: 'anna', attempted: true,
      sentBooks: { battles: 4, wins: 2, losses: 2, damage: 10, healing: 1 },
    });
    books.battles = 5;
    books.wins = 3;
    books.writes = false;
    await expect(deliverPendingReport(row, { retry: true })).resolves.toBe(false);
    expect(books.sends).toBe(1);
    expect(readPendingBattleSyncs()).toMatchObject([{ fightId: 'a' }]);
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

  it('sends a verified ranking call before opening an unlocked ticket', async () => {
    rememberPendingBattleSync({
      fightId: 'verified', won: true, damageDealt: 8, healingDone: 0, coinsEarned: 30,
      owner: 'anna', verified: true,
    });
    rememberPendingBattleSync({
      fightId: 'board', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5,
      owner: 'anna',
    });
    const order = [];
    const openTicket = vi.fn(async () => {
      order.push('ticket');
      return { ticket_id: 'plain' };
    });
    books.writes = false;
    await flushPendingReports('anna', { openTicket });
    expect(order).toEqual(['ticket']);
    expect(books.sends).toBe(2);
    expect(readPendingBattleSyncs()).toMatchObject([{ fightId: 'board' }]);
  });

  it('leaves another account\'s report alone', async () => {
    rememberPendingBattleSync({
      fightId: 'berts', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5,
      owner: 'bert', battlesBefore: 1,
    });
    await flushPendingReports('anna');
    expect(readPendingBattleSyncs()).toMatchObject([{ fightId: 'berts' }]);
  });

  it('does not flush a report that names no account', async () => {
    rememberPendingBattleSync({
      fightId: 'legacy', won: true, damageDealt: 2, healingDone: 0, coinsEarned: 25,
    });
    await flushPendingReports('anna');
    expect(books.sends).toBe(0);
    expect(readPendingBattleSyncs()).toMatchObject([{ fightId: 'legacy', owner: null }]);
  });

  it('does not open a ticket or send when the unlocked ticket did not open', async () => {
    rememberPendingBattleSync({
      fightId: 'board', won: true, damageDealt: 2, healingDone: 0, coinsEarned: 25,
      owner: 'anna',
    });
    await flushPendingReports('anna', { openTicket: async () => null });
    expect(books.sends).toBe(0);
    expect(readPendingBattleSyncs()).toMatchObject([{ fightId: 'board' }]);
  });
});
