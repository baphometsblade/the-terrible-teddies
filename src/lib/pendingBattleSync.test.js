import { beforeEach, describe, expect, it } from 'vitest';
import {
  PENDING_BATTLE_SYNC_KEY, clearPendingBattleSync, readPendingBattleSync, rememberPendingBattleSync,
} from './pendingBattleSync';

describe('pending battle sync', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('round-trips a report and ignores junk', () => {
    rememberPendingBattleSync({
      won: false, damageDealt: 4, healingDone: 1, coinsEarned: 5, owner: 'anna',
    });
    expect(readPendingBattleSync()).toEqual({
      won: false, damageDealt: 4, healingDone: 1, coinsEarned: 5, owner: 'anna',
    });
    localStorage.setItem(PENDING_BATTLE_SYNC_KEY, '{');
    expect(readPendingBattleSync()).toBeNull();
    rememberPendingBattleSync({ won: true, damageDealt: 2, healingDone: 0, coinsEarned: 25, owner: 'anna' });
    clearPendingBattleSync();
    expect(readPendingBattleSync()).toBeNull();
  });
});
