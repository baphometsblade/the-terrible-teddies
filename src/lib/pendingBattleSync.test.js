import { beforeEach, describe, expect, it } from 'vitest';
import {
  PENDING_BATTLE_SYNC_KEY, clearPendingBattleSync, readPendingBattleSync,
  readPendingBattleSyncs, rememberPendingBattleSync,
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
    expect(readPendingBattleSync().fightId).toEqual(expect.any(String));
  });
});
