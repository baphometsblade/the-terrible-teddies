import { describe, expect, it } from 'vitest';
import { battleCoins } from './battleCoins';
import { weekCoinBonus } from './loginStreak';
import { comebackFor } from './comeback';
import {
  BATTLE_COIN_CAP, DAILY_TABLE, GRANT_ONE_CAP, GRANT_PURSE_CAP, MORNING_COINS,
  dailyBonusCoins, grantPurseDelta, hasAuthSession, parseCoinGrant, serverBattleCoins,
  takePeriodGrant, verifiedFightExtra,
} from './coinGrants';

describe('server coin grants ignore a forged amount', () => {
  it('pays the fight formula, not the coins the client names', () => {
    const honest = battleCoins(true, 1);
    expect(serverBattleCoins({
      won: true, streakAfter: 1, clientCoins: 1000,
    })).toBe(honest);
    expect(serverBattleCoins({
      won: false, streakAfter: 9, clientCoins: 1000,
    })).toBe(battleCoins(false, 0));
    expect(serverBattleCoins({
      won: true, streakAfter: 4, doublerActive: true, clientCoins: 1,
    })).toBe(Math.min(BATTLE_COIN_CAP, battleCoins(true, 4) * 2));
  });

  it('pays a locked deal nothing here, so the replay is not paid twice', () => {
    expect(serverBattleCoins({
      won: true, streakAfter: 3, lockedDeal: true, doublerActive: true, clientCoins: 1000,
    })).toBe(0);
  });

  it('adds only the extra above a verified ticket, not a client total', () => {
    const base = 30;
    expect(verifiedFightExtra({
      base, doublerActive: true, clientCoins: 9999,
    })).toBe(base);
    expect(verifiedFightExtra({
      base, doublerActive: true, night: { num: 3, den: 2 }, nightClaimed: false, clientCoins: 1000,
    })).toBe(Math.floor(base * 2 * 3 / 2) - base);
    expect(verifiedFightExtra({
      base, doublerActive: false, night: { num: 2, den: 1 }, nightClaimed: true, clientCoins: 400,
    })).toBe(0);
  });

  it('pays the daily table and the comeback, not an offered number', () => {
    expect(dailyBonusCoins({ streak: 1, offered: 9999 })).toBe(DAILY_TABLE[0]);
    expect(dailyBonusCoins({ streak: 2, offered: 1 })).toBe(DAILY_TABLE[1]);
    expect(dailyBonusCoins({ streak: 8, offered: 0 })).toBe(DAILY_TABLE[0] + weekCoinBonus(DAILY_TABLE[0], 8));
    const back = comebackFor(7);
    expect(dailyBonusCoins({ streak: 1, gap: 7, offered: 5 })).toBe(DAILY_TABLE[0] + back.coins);
    expect(MORNING_COINS).toBe(40);
  });

  it('rejects a receipt whose coins or purse were not the server’s', () => {
    const good = {
      ok: true, kind: 'daily', due: true, replay: false,
      period: '2026-12-15', coins: 50, purse: 50, streak: 1,
    };
    expect(parseCoinGrant(good, 'daily').coins).toBe(50);
    expect(parseCoinGrant({ ...good, coins: 99999 }, 'daily')).toBeNull();
    expect(parseCoinGrant({ ...good, coins: 50.5 }, 'daily')).toBeNull();
    expect(parseCoinGrant({ ...good, purse: GRANT_PURSE_CAP + 1 }, 'daily')).toBeNull();
    expect(parseCoinGrant({ ...good, period: 'today' }, 'daily')).toBeNull();
    expect(parseCoinGrant({ ...good, kind: 'morning' }, 'daily')).toBeNull();
    expect(parseCoinGrant({ ok: true, kind: 'morning', due: false }, 'morning')).toEqual({
      due: false, coins: 0, purse: null,
    });
  });
});

describe('a period pays once', () => {
  it('returns the stored coins and adds nothing on a repeat', () => {
    const ledger = new Map();
    const first = takePeriodGrant(ledger, {
      user: 'a', kind: 'daily', period: '2026-12-15', coins: 50, offered: 2000,
    });
    const again = takePeriodGrant(ledger, {
      user: 'a', kind: 'daily', period: '2026-12-15', coins: 2000, offered: 2000,
    });
    expect(first).toEqual({ replay: false, coins: 50, added: 50 });
    expect(again).toEqual({ replay: true, coins: 50, added: 0 });
    const next = takePeriodGrant(ledger, {
      user: 'a', kind: 'daily', period: '2026-12-16', coins: 75,
    });
    expect(next.added).toBe(75);
    expect(takePeriodGrant(ledger, {
      user: 'a', kind: 'morning', period: '2026-12-15', coins: MORNING_COINS,
    }).added).toBe(MORNING_COINS);
  });

  it('credits a purse once, and not a total past the cap', () => {
    expect(grantPurseDelta(50, 0)).toBe(50);
    expect(grantPurseDelta(50, 50)).toBe(0);
    expect(grantPurseDelta(40, 50)).toBe(0);
    expect(grantPurseDelta(GRANT_ONE_CAP + 1, 0)).toBe(GRANT_ONE_CAP + 1);
    expect(grantPurseDelta(GRANT_PURSE_CAP + 1, 0)).toBe(0);
    expect(grantPurseDelta(12.5, 0)).toBe(0);
    expect(grantPurseDelta(-40, 0)).toBe(0);
  });
});

describe('old clients', () => {
  it('still have a session check that does not throw without storage', () => {
    expect(hasAuthSession()).toBe(false);
  });
});
