// Server-authoritative coin grants. The formulas here are what
// supabase/migrations/20261215190000_server_coin_grants.sql pays. A caller
// may pass a coin amount; it is never read. The server decides the amount
// from its clock, the stored streak, and a doubler window it recorded.

import { battleCoins } from './battleCoins';
import { weekCoinBonus } from './loginStreak';
import { comebackFor } from './comeback';

export const DAILY_TABLE = Object.freeze([50, 75, 100, 100, 150, 200, 300]);
export const MORNING_COINS = 40;
export const DOUBLER_HOURS = 24;
export const DOUBLER_GEMS = 25;
export const GRANT_ONE_CAP = 2000;
export const BATTLE_COIN_CAP = 1000;
export const GRANT_PURSE_CAP = 200_000;

const whole = (n) => Math.max(0, Math.floor(Number(n) || 0));

/** Coins one daily claim pays. `offered` is ignored: the table and the gap decide. */
export function dailyBonusCoins({ streak = 1, gap = null, offered = 0 } = {}) {
  void offered;
  const n = Math.min(10000, Math.max(1, whole(streak)));
  const day = ((n - 1) % DAILY_TABLE.length) + 1;
  const base = DAILY_TABLE[day - 1];
  let coins = base + weekCoinBonus(base, n);
  const back = gap == null ? null : comebackFor(gap);
  if (back) coins += back.coins;
  return Math.min(GRANT_ONE_CAP, Math.max(0, coins));
}

/**
 * What a fight pays on the leaderboard. `clientCoins` is the number an old
 * client still sends. It does not change the result. A locked deal pays
 * nothing here: the replay already paid the base, and the extra is a
 * separate claim.
 */
export function serverBattleCoins({
  won = false,
  streakAfter = 0,
  doublerActive = false,
  night = null,
  lockedDeal = false,
  clientCoins = 0,
} = {}) {
  void clientCoins;
  if (lockedDeal) return 0;
  let coins = battleCoins(won === true, streakAfter);
  if (doublerActive) coins *= 2;
  if (night && whole(night.den) > 0 && whole(night.num) > 0) {
    coins = Math.floor((coins * whole(night.num)) / whole(night.den));
  }
  return Math.min(BATTLE_COIN_CAP, Math.max(0, coins));
}

/**
 * Coins to add on top of a verified fight's stored base. The base is the
 * ticket's coins, not a number from the client. A night already claimed
 * this period does not scale again.
 */
export function verifiedFightExtra({
  base = 0,
  doublerActive = false,
  night = null,
  nightClaimed = false,
  clientCoins = 0,
} = {}) {
  void clientCoins;
  const start = Math.min(BATTLE_COIN_CAP, Math.max(0, whole(base)));
  let pay = start;
  if (doublerActive) pay = Math.min(BATTLE_COIN_CAP, pay * 2);
  if (!nightClaimed && night && whole(night.den) > 0) {
    pay = Math.min(BATTLE_COIN_CAP, Math.floor((pay * whole(night.num)) / whole(night.den)));
  }
  return pay - start;
}

/**
 * One grant per player per period. A second take returns the stored coins
 * and adds nothing. `offered` is discarded.
 */
export function takePeriodGrant(ledger, { user, kind, period, coins, offered = 0 }) {
  void offered;
  const key = `${user}|${kind}|${period}`;
  const amount = Math.min(GRANT_ONE_CAP, Math.max(0, whole(coins)));
  if (ledger.has(key)) {
    return { replay: true, coins: ledger.get(key), added: 0 };
  }
  ledger.set(key, amount);
  return { replay: false, coins: amount, added: amount };
}

/** Rise in a server purse this save has not credited. A made-up total adds nothing. */
export function grantPurseDelta(purse, synced) {
  if (!Number.isInteger(purse) || purse < 0 || purse > GRANT_PURSE_CAP) return 0;
  const mark = Number.isInteger(synced) && synced >= 0 ? Math.min(GRANT_PURSE_CAP, synced) : 0;
  const delta = purse - mark;
  if (delta <= 0) return 0;
  return delta;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A daily or morning receipt the client will credit. Anything else — a
 * chosen amount, a missing period, a purse past the cap — is not a grant.
 * `due: false` is a real answer that pays nothing.
 */
export function parseCoinGrant(raw, kind) {
  if (!raw || typeof raw !== 'object' || raw.ok !== true || raw.kind !== kind) return null;
  if (raw.due === false) return Object.freeze({ due: false, coins: 0, purse: null });
  if (!Number.isInteger(raw.coins) || raw.coins < 0 || raw.coins > GRANT_ONE_CAP) return null;
  if (!Number.isInteger(raw.purse) || raw.purse < 0 || raw.purse > GRANT_PURSE_CAP) return null;
  if (typeof raw.period !== 'string' || !DATE.test(raw.period)) return null;
  return Object.freeze({
    due: true,
    coins: raw.coins,
    purse: raw.purse,
    period: raw.period,
    replay: raw.replay === true,
    streak: Number.isInteger(raw.streak) ? raw.streak : null,
  });
}

/** A stored Supabase session, read without asking the network. */
export function hasAuthSession() {
  try {
    if (typeof localStorage === 'undefined') return false;
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith('sb-') || !key.endsWith('-auth-token')) continue;
      const raw = localStorage.getItem(key);
      if (raw && raw.includes('access_token')) return true;
    }
  } catch {
    return false;
  }
  return false;
}
