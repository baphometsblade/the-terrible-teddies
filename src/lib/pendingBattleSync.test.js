import { beforeEach, describe, expect, it } from 'vitest';
import {
  PENDING_BATTLE_SYNC_KEY, clearPendingBattleSync, readPendingBattleSync,
  markPendingAttempt, readPendingBattleSyncs, rememberPendingBattleSync,
} from './pendingBattleSync';

describe('pending battle sync', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('round-trips a report and ignores junk', () => {
    rememberPendingBattleSync({
      fightId: 'fight-a', won: false, damageDealt: 4, healingDone: 1, coinsEarned: 5, owner: 'anna',
    });
    expect(readPendingBattleSync()).toMatchObject({
      fightId: 'fight-a', won: false, damageDealt: 4, healingDone: 1, coinsEarned: 5, owner: 'anna',
    });
    localStorage.setItem(PENDING_BATTLE_SYNC_KEY, '{');
    expect(readPendingBattleSync()).toBeNull();
    rememberPendingBattleSync({
      fightId: 'fight-b', won: true, damageDealt: 2, healingDone: 0, coinsEarned: 25, owner: 'anna',
    });
    clearPendingBattleSync('fight-a');
    expect(readPendingBattleSync()).toMatchObject({ fightId: 'fight-b' });
    clearPendingBattleSync('fight-b');
    expect(readPendingBattleSync()).toBeNull();
  });

  it('keeps two fights apart, and a late clear of the first leaves the second', () => {
    rememberPendingBattleSync({
      fightId: 'one', won: true, damageDealt: 1, healingDone: 0, coinsEarned: 30, owner: 'anna',
    });
    rememberPendingBattleSync({
      fightId: 'two', won: false, damageDealt: 2, healingDone: 0, coinsEarned: 5, owner: 'anna',
    });
    expect(readPendingBattleSyncs().map((row) => row.fightId)).toEqual(['one', 'two']);
    clearPendingBattleSync('one');
    expect(readPendingBattleSyncs()).toMatchObject([{ fightId: 'two', won: false }]);
  });

  it('reads a single-row save left by the previous client', () => {
    localStorage.setItem(PENDING_BATTLE_SYNC_KEY, JSON.stringify({
      won: true, damageDealt: 7, healingDone: 0, coinsEarned: 30, owner: 'anna',
    }));
    expect(readPendingBattleSync()).toMatchObject({ won: true, damageDealt: 7, owner: 'anna' });
    const id = readPendingBattleSync().fightId;
    expect(id).toEqual(expect.any(String));
    expect(readPendingBattleSync().fightId).toBe(id);
    expect(JSON.parse(localStorage.getItem(PENDING_BATTLE_SYNC_KEY)).rows[0].fightId).toBe(id);
  });

  it('keeps the pre-send snapshot when the same fight is remembered again', () => {
    rememberPendingBattleSync({
      fightId: 'fight-a', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5, owner: 'anna',
    });
    markPendingAttempt('fight-a', { battles: 4, wins: 2, losses: 2, damage: 10, healing: 1 });
    rememberPendingBattleSync({
      fightId: 'fight-a', won: false, damageDealt: 1, healingDone: 0, coinsEarned: 5, owner: 'anna',
    });
    expect(readPendingBattleSync()).toMatchObject({
      fightId: 'fight-a', attempted: true,
      sentBooks: { battles: 4, wins: 2, losses: 2, damage: 10, healing: 1 },
    });
  });

  it('keeps five waiting reports rather than dropping the oldest unsent one', () => {
    for (let i = 0; i < 5; i += 1) {
      rememberPendingBattleSync({
        fightId: `f${i}`, won: true, damageDealt: 1, healingDone: 0, coinsEarned: 25, owner: 'anna',
      });
    }
    expect(readPendingBattleSyncs().map((row) => row.fightId)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4']);
  });
});
