import { describe, expect, it } from 'vitest';
import {
  CLOCK_SKEW_MS, TILL_NOTICE, anchorEconomy, currentSeasonNumber, overlayServerSave,
  parseStamp, projectEconomy, reconcileEconomy, stripClientAuthority,
} from './saveEconomy';

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const TODAY = 'Tue Dec 15 2026';
const YESTERDAY = 'Mon Dec 14 2026';

function wallet(over = {}) {
  return {
    coins: 100,
    gems: 10,
    gemDebt: 0,
    lastSyncedServerGems: 0,
    pendingGemCharges: [],
    xp: 0,
    level: 1,
    seasonXP: 0,
    ownedCards: [1, 2, 3],
    cardStars: { 1: 1 },
    cardPacks: 1,
    premiumPacks: 0,
    legendaryPacks: 0,
    decksUnlocked: false,
    storageUnlocked: false,
    bonusDeckSlot: false,
    instantOpen: false,
    hasBattlePassPremium: false,
    unlockedCosmetics: [],
    claimedPlaques: [],
    coinDoublerExpiresAt: null,
    crawlGateUntil: null,
    seasonKey: 'season-3',
    lastLoginDate: YESTERDAY,
    lastBattleDate: null,
    morningAfterDate: null,
    firstSeenDate: YESTERDAY,
    dailyKey: null,
    sellbackDay: null,
    earnedOpensDay: null,
    packStreakDay: null,
    skipDay: null,
    shieldBoughtDay: null,
    paidRerollDay: null,
    dailyStatsDate: YESTERDAY,
    weeklyStatsDate: YESTERDAY,
    crawlClaimedWeek: null,
    catchUpWeek: null,
    playersCoinsMark: 0,
    purchasedGemsMark: 0,
    partyMark: 0,
    packCoinsMark: 0,
    battlesMark: 0,
    packRowsMark: 0,
    gemBank: 0,
    cardSlots: 0,
    packBank: 0,
    bonusBank: 0,
    economyRev: 4,
    ...over,
  };
}

function run(incoming, acceptedOver = {}, ledger = {}, extra = {}) {
  return reconcileEconomy({
    accepted: wallet(acceptedOver),
    incoming,
    ledger,
    now: NOW,
    ...extra,
  });
}

describe('parseStamp', () => {
  it('reads a JS date stamp and an ISO day, and rejects a calendar lie', () => {
    expect(parseStamp(TODAY)).toBe(Date.UTC(2026, 11, 15));
    expect(parseStamp('2026-12-15')).toBe(Date.UTC(2026, 11, 15));
    expect(parseStamp('Tue Feb 31 2026')).toBeNull();
    expect(parseStamp('not a day')).toBeNull();
  });
});

describe('reconcileEconomy', () => {
  it('clamps inflated coins to the ledger and says so', () => {
    const result = run({ coins: 999999 });
    expect(result.accepted.coins).toBe(100);
    expect(result.clamped).toBe(true);
    expect(result.reasons).toContain('economy');
    expect(result.notice).toBe(TILL_NOTICE);
  });

  it('lets a save rise only by coins the server has recorded', () => {
    const result = run({ coins: 140 }, {}, { playerCoins: 40 });
    expect(result.accepted.coins).toBe(140);
    expect(result.clamped).toBe(false);
    expect(result.accepted.playersCoinsMark).toBe(40);
  });

  it('keeps a grant when a stale save uploads the old balance', () => {
    const result = run({ coins: 100 }, {}, { playerCoins: 40 });
    expect(result.accepted.coins).toBe(100);
    expect(result.accepted.playersCoinsMark).toBe(0);
    expect(projectEconomy(result.accepted, { playerCoins: 40 }).coins).toBe(140);
  });

  it('accepts a spend and will not put those coins back', () => {
    const spent = run({ coins: 80 });
    expect(spent.accepted.coins).toBe(80);
    expect(spent.clamped).toBe(false);
    const restored = reconcileEconomy({
      accepted: spent.accepted,
      incoming: { coins: 100 },
      ledger: {},
      now: NOW,
    });
    expect(restored.accepted.coins).toBe(80);
    expect(restored.clamped).toBe(true);
  });

  it('does not eat a pending grant when the other device spent', () => {
    const spent = run({ coins: 80 }, {}, { playerCoins: 40 });
    expect(spent.accepted.coins).toBe(80);
    expect(projectEconomy(spent.accepted, { playerCoins: 40 }).coins).toBe(120);
  });

  it('clamps inflated gems and allows a purchase the ledger recorded', () => {
    expect(run({ gems: 5000 }).accepted.gems).toBe(10);
    const bought = run({ gems: 60 }, { purchasedGemsMark: 0 }, { purchasedGems: 50 });
    expect(bought.accepted.gems).toBe(60);
    expect(bought.clamped).toBe(false);
  });

  it('applies a purchase reversal even when the save still claims the gems', () => {
    const result = run({ gems: 80 }, { gems: 80, purchasedGemsMark: 150 }, { purchasedGems: 100 });
    expect(result.accepted.gems).toBe(30);
    expect(result.clamped).toBe(true);
  });

  it('drops injected cards and keeps a card the pack ledger named', () => {
    const injected = run({ ownedCards: [1, 2, 3, 480] });
    expect(injected.accepted.ownedCards).toEqual([1, 2, 3]);
    expect(injected.reasons).toContain('economy');
    const packed = run({ ownedCards: [1, 2, 3, 50] }, {}, { packCardIds: [50] });
    expect(packed.accepted.ownedCards).toEqual([1, 2, 3, 50]);
    expect(packed.clamped).toBe(false);
  });

  it('spends a server card slot on one new card and not a second', () => {
    const result = run({ ownedCards: [1, 2, 3, 9, 10] }, { cardSlots: 1 });
    expect(result.accepted.ownedCards).toEqual([1, 2, 3, 9]);
    expect(result.accepted.cardSlots).toBe(0);
    expect(result.clamped).toBe(true);
  });

  it('clamps XP to the battles the server has counted', () => {
    const forged = run({ level: 40, xp: 0 });
    expect(forged.accepted.level).toBe(1);
    expect(forged.accepted.xp).toBe(0);
    expect(forged.reasons).toContain('economy');
    const earned = run({ level: 1, xp: 50 }, {}, { battles: 1 });
    expect(earned.accepted.level).toBe(1);
    expect(earned.accepted.xp).toBe(50);
    expect(earned.clamped).toBe(false);
  });

  it('pays the level-up coin bonus the XP room actually crossed', () => {
    // Level 1 takes 100 XP. 80 banked plus one battle's 50 crosses it.
    const result = run(
      { level: 2, xp: 30, coins: 300 },
      { xp: 80, coins: 100 },
      { battles: 1 },
    );
    expect(result.accepted.level).toBe(2);
    expect(result.accepted.xp).toBe(30);
    expect(result.accepted.coins).toBe(300);
    expect(result.clamped).toBe(false);
  });

  it('rejects a future claim date and a backdated one', () => {
    const future = run({ lastLoginDate: 'Wed Dec 15 2099' });
    expect(future.accepted.lastLoginDate).toBe(YESTERDAY);
    expect(future.reasons).toContain('timestamp');
    expect(future.notice).toBe(TILL_NOTICE);
    const back = run({ lastLoginDate: 'Sun Dec 13 2026' });
    expect(back.accepted.lastLoginDate).toBe(YESTERDAY);
    expect(back.reasons).toContain('timestamp');
  });

  it('accepts today and will not move a season backwards or past the live one', () => {
    expect(currentSeasonNumber(NOW)).toBe(3);
    const today = run({ lastLoginDate: TODAY, dailyStatsDate: TODAY });
    expect(today.accepted.lastLoginDate).toBe(TODAY);
    expect(today.clamped).toBe(false);
    const back = run({ seasonKey: 'season-1' });
    expect(back.accepted.seasonKey).toBe('season-3');
    expect(back.reasons).toContain('timestamp');
    const ahead = run({ seasonKey: 'season-9' });
    expect(ahead.accepted.seasonKey).toBe('season-3');
  });

  it('rejects a doubler expiry the server never sold and a far-future gate', () => {
    const doubler = run({ coinDoublerExpiresAt: NOW + 48 * 3600 * 1000 });
    expect(doubler.accepted.coinDoublerExpiresAt).toBeNull();
    expect(doubler.reasons).toContain('timestamp');
    const sold = run(
      { coinDoublerExpiresAt: NOW + 3600 * 1000 },
      {},
      { doublerEndsAt: NOW + 3600 * 1000 },
    );
    expect(sold.accepted.coinDoublerExpiresAt).toBe(NOW + 3600 * 1000);
    const gate = run({ crawlGateUntil: NOW + 7 * 86400000 });
    expect(gate.accepted.crawlGateUntil).not.toBe(NOW + 7 * 86400000);
    expect(gate.reasons).toContain('timestamp');
  });

  it('flags a forged integrity mac and a replayed economy revision', () => {
    const mac = run({ coins: 100 }, {}, {}, { suppliedMac: 'forged', storedMac: 'real-mac' });
    expect(mac.reasons).toContain('integrity');
    expect(mac.accepted.coins).toBe(100);
    const replay = run({ coins: 999999 }, {}, {}, { suppliedEconomyRev: 1 });
    expect(replay.reasons).toContain('replay');
    expect(replay.accepted.coins).toBe(100);
    const quiet = run({ coins: 100 });
    expect(quiet.reasons).not.toContain('integrity');
    expect(quiet.reasons).not.toContain('replay');
  });

  it('keeps an honest save and an omitted field from an old client', () => {
    const honest = run({ coins: 100, gems: 10, level: 1, xp: 0, ownedCards: [1, 2, 3] });
    expect(honest.clamped).toBe(false);
    expect(honest.notice).toBeNull();
    const partial = run({ playerName: 'Still Here' });
    expect(partial.accepted.coins).toBe(100);
    expect(partial.accepted.level).toBe(1);
    expect(partial.clamped).toBe(false);
  });

  it('turns a gem spend into coins at the bag rate and not into a free premium pass', () => {
    const bag = run({ gems: 0, coins: 100 + 10 * 60 });
    expect(bag.accepted.gems).toBe(0);
    expect(bag.accepted.coins).toBe(700);
    expect(bag.clamped).toBe(false);
    const pass = run({ gems: 10, hasBattlePassPremium: true });
    expect(pass.accepted.hasBattlePassPremium).toBe(false);
    expect(pass.reasons).toContain('economy');
  });

  it('strips a client rating and lays the corrected coins back on the payload', () => {
    const stripped = stripClientAuthority({ coins: 5, rating: 2400, economyMac: 'nope', playerName: 'A' });
    expect(stripped.rating).toBeUndefined();
    expect(stripped.economyMac).toBeUndefined();
    expect(stripped.playerName).toBe('A');
    const laid = overlayServerSave({ coins: 999, playerName: 'A', level: 4 }, { coins: 100, level: 1 });
    expect(laid.coins).toBe(100);
    expect(laid.level).toBe(1);
    expect(laid.playerName).toBe('A');
  });
});

describe('anchorEconomy', () => {
  it('keeps an honest first upload and still rejects a future stamp', () => {
    const far = 'Wed Dec 15 2099';
    expect(parseStamp(far)).toBeGreaterThan(NOW + CLOCK_SKEW_MS);
    const result = anchorEconomy({
      coins: 4321,
      gems: 210,
      level: 7,
      xp: 40,
      ownedCards: [1, 2, 7],
      lastLoginDate: far,
    }, {}, NOW);
    expect(result.accepted.coins).toBe(4321);
    expect(result.accepted.gems).toBe(210);
    expect(result.accepted.level).toBe(7);
    expect(result.accepted.ownedCards).toEqual([1, 2, 7]);
    expect(result.accepted.lastLoginDate).toBeNull();
    expect(result.reasons).toContain('timestamp');
  });
});
