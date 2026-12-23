import { describe, expect, it } from 'vitest';
import {
  AMOUNTS, CLOCK_SKEW_MS, HELD_ONCE, KEPT_THROUGH_RESET, TILL_NOTICE, TILL_REACH, addShortfall, anchorEconomy,
  currentSeasonNumber, lifetimeXp, overlayServerSave, parseStamp, projectEconomy, reconcileEconomy, settleTill,
  shortfall, stillOwed, stripClientAuthority,
} from './saveEconomy';
import { ACHIEVEMENTS, DAILY_REWARDS, SHOP_ITEMS, keptThroughReset, useGameStore } from '@/stores/gameStore';
import { getCurrentSeason } from '@/utils/season';
import { BATTLE_PASS_REWARDS } from './battlePass';
import { LEVEL_TRACK } from './levelTrack';
import { PLAQUES } from './plaques';
import { STORY_CHAPTERS } from './storyCampaign';
import { CRAWL_REWARD } from './barCrawl';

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

describe('settleTill: what this device keeps of an answer', () => {
  const DAY = 24 * 3600 * 1000;
  const sent = (over = {}) => ({
    coins: 900, gems: 40, level: 6, xp: 30, seasonXP: 700,
    cardPacks: 3, premiumPacks: 0, legendaryPacks: 0,
    ownedCards: [1, 2, 3, 66], cardStars: { 1: 2 },
    instantOpen: true, decksUnlocked: true, hasBattlePassPremium: true, unlockedCosmetics: ['gold-border'],
    lastSyncedServerGems: 20, pendingGemCharges: [80], gemDebt: 0,
    coinDoublerExpiresAt: NOW + DAY, crawlGateUntil: 0, seasonKey: 'season-4', lastLoginDate: TODAY,
    playerName: 'Still Here',
    ...over,
  });
  // The server's side of it: nothing it has a ledger for.
  const short = (over = {}) => ({
    coins: 100, gems: 10, level: 1, xp: 0, seasonXP: 0,
    cardPacks: 1, premiumPacks: 0, legendaryPacks: 0,
    ownedCards: [1, 2, 3], cardStars: { 1: 1 },
    instantOpen: false, decksUnlocked: false, hasBattlePassPremium: false, unlockedCosmetics: [],
    lastSyncedServerGems: 100, pendingGemCharges: [], gemDebt: 7,
    coinDoublerExpiresAt: null, crawlGateUntil: NOW + DAY, seasonKey: 'season-3', lastLoginDate: TODAY,
    ...over,
  });

  it('keeps every amount, unlock and gem book the device holds', () => {
    expect(settleTill(sent(), short(), null, NOW)).toEqual(sent());
  });

  it('keeps the claim dates the device claimed on, so a date refused by the server is not claimed again', () => {
    const kept = settleTill(sent(), short({ lastLoginDate: 'Wed Dec 15 2100', dailyKey: '2100-12-15' }), null, NOW);
    expect(kept.lastLoginDate).toBe(TODAY);
    expect(kept.dailyKey).toBeUndefined();
  });

  it('gives up only the balance that jumped past anything play can earn', () => {
    const before = sent({ coins: 850 });
    const kept = settleTill(sent({ coins: 999_999_999, gems: 90 }), short(), before, NOW);
    expect(kept.coins).toBe(850);
    expect(kept.gems).toBe(90);
    expect(kept.instantOpen).toBe(true);
    for (const key of ['gems', 'seasonXP', 'cardPacks', 'premiumPacks', 'legendaryPacks']) {
      expect(settleTill(sent({ [key]: 90_000_000 }), short(), sent(), NOW)[key], key).toBe(sent()[key]);
    }
    expect(settleTill(sent({ level: 190 }), short(), sent(), NOW)).toMatchObject({ level: 6, xp: 30 });
    expect(settleTill(sent({ coinDoublerExpiresAt: NOW + 4000 * DAY }), short(), sent(), NOW).coinDoublerExpiresAt).toBeNull();
  });

  it('measures the jump from the last save both had, not from what the ledgers can explain', () => {
    const before = sent({ coins: 5_000_000 });
    expect(settleTill(sent({ coins: 5_000_400 }), short(), before, NOW).coins).toBe(5_000_400);
    // With no such save to go by, the server's amounts are all there is.
    expect(settleTill(sent({ coins: 5_000_400 }), short(), null, NOW).coins).toBe(100);
  });

  it('never doubts bought gems, on top of earned ones the ledgers have not heard of', () => {
    const before = sent({ gems: 1810, lastSyncedServerGems: 0 });
    const bought = sent({ gems: 5560, lastSyncedServerGems: 3750 });
    // The server's copy of the mark stays where the account's first save had it.
    expect(settleTill(bought, short({ lastSyncedServerGems: 0 }), before, NOW).gems).toBe(5560);
    expect(settleTill({ ...bought, gems: 5560 + 1501 }, short(), before, NOW).gems).toBe(1810);
  });

  it('changes nothing when the server sends no save back', () => {
    expect(settleTill(sent(), null, null, NOW)).toEqual(sent());
  });

  // Everything a player could cash in between two uploads, from the tables the
  // rewards are paid from. Retune one past the reach and this says so.
  it('reaches past every one-off reward in the game claimed at once, twice over', () => {
    const tiles = BATTLE_PASS_REWARDS.flatMap((tier) => [tier.free, tier.premium]);
    const total = (type) => tiles.filter((r) => r.type === type).reduce((sum, r) => sum + r.amount, 0);
    const sum = (rows, key) => rows.reduce((n, row) => n + (row[key] || 0), 0);
    const coins = total('coins') + sum(ACHIEVEMENTS, 'reward') + sum(LEVEL_TRACK, 'coins') + sum(PLAQUES, 'coins')
      + sum(DAILY_REWARDS, 'coins') + CRAWL_REWARD.coins;
    const gems = total('gems') + sum(DAILY_REWARDS, 'gems');
    const packs = total('pack') + sum(LEVEL_TRACK, 'packs') + sum(DAILY_REWARDS, 'packs') + CRAWL_REWARD.packs;
    expect(coins).toBeGreaterThan(30_000);
    expect(TILL_REACH.coins).toBeGreaterThan(2 * coins);
    expect(TILL_REACH.gems).toBeGreaterThan(2 * gems);
    expect(TILL_REACH.cardPacks).toBeGreaterThan(2 * packs);
    // The Back Room's story, on top of all of it.
    expect(TILL_REACH.coins).toBeGreaterThan(2 * (coins + sum(STORY_CHAPTERS, 'coins')));
    expect(TILL_REACH.cardPacks).toBeGreaterThan(2 * (packs + sum(STORY_CHAPTERS, 'packs')));
    expect(TILL_REACH.seasonXP).toBeGreaterThan(BATTLE_PASS_REWARDS.at(-1).xpRequired);
    // And what those gems buy.
    const price = (id) => SHOP_ITEMS.find((item) => item.id === id).price;
    expect(TILL_REACH.premiumPacks).toBeGreaterThanOrEqual(TILL_REACH.gems / price('premium_pack'));
    expect(TILL_REACH.legendaryPacks).toBeGreaterThanOrEqual(TILL_REACH.gems / price('legendary_pack'));
    expect(TILL_REACH.doublerMs / DAY).toBeGreaterThanOrEqual(TILL_REACH.gems / price('coin_doubler'));
  });

  describe('what the account lacks', () => {
    it('is nothing for two saves that hold the same, or an account that holds more', () => {
      expect(shortfall(sent(), sent())).toBeNull();
      expect(shortfall(short({ seasonKey: 'season-4' }), sent())).toBeNull();
    });

    it('put back on the account\'s copy, gives this device\'s save again', () => {
      const back = addShortfall(short({ seasonKey: 'season-4' }), shortfall(sent(), short()));
      for (const key of ['coins', 'gems', 'level', 'xp', 'seasonXP', 'cardPacks', 'premiumPacks', 'legendaryPacks',
        'ownedCards', 'cardStars', 'instantOpen', 'decksUnlocked', 'hasBattlePassPremium', 'unlockedCosmetics',
        'coinDoublerExpiresAt']) expect(back[key], key).toEqual(sent()[key]);
    });

    it('goes on top of what another device has done since, and gives no card or star twice', () => {
      const since = short({
        seasonKey: 'season-4', coins: 20, gems: 60, level: 2, xp: 10, ownedCards: [1, 2, 3, 66, 70], cardStars: { 1: 3, 2: 1 },
      });
      const back = addShortfall(since, shortfall(sent(), short()));
      expect(back).toMatchObject({ coins: 820, gems: 90, ownedCards: [1, 2, 3, 66, 70], cardStars: { 1: 3, 2: 1 } });
      expect(lifetimeXp(back.level, back.xp)).toBe(lifetimeXp(2, 10) + lifetimeXp(6, 30));
    });

    it('leaves the season\'s own things in the season they were earned in', () => {
      const back = addShortfall(short({ seasonKey: 'season-5' }), shortfall(sent(), short()));
      expect([back.seasonXP, back.hasBattlePassPremium, back.coins]).toEqual([0, false, 900]);
    });

    it('is owed only as far as this device still has it, and not what it has earned since', () => {
      const owed = shortfall(sent(), short());
      const now = sent({ coins: 300, gems: 90, cardPacks: 1, cardStars: { 1: 2, 2: 1 } });
      const back = addShortfall(short({ seasonKey: 'season-4' }), stillOwed(owed, shortfall(now, short())));
      expect([back.coins, back.gems, back.cardPacks]).toEqual([300, 40, 1]);
      expect([back.ownedCards, back.cardStars]).toEqual([sent().ownedCards, sent().cardStars]);
      expect(stillOwed(owed, null)).toBeNull();
      expect(stillOwed(null, owed)).toBeNull();
    });

    it('after a reset, brings back only what a reset keeps', () => {
      const back = addShortfall(short({ seasonKey: 'season-4' }), shortfall(sent(), short()), { afterReset: true });
      expect(back).toMatchObject({
        gems: 40, unlockedCosmetics: ['gold-border'], hasBattlePassPremium: true, coinDoublerExpiresAt: NOW + DAY,
        coins: 100, level: 1, xp: 0, seasonXP: 0, cardPacks: 1, ownedCards: [1, 2, 3], cardStars: { 1: 1 },
        // The Shortcuts bought with gems are paid for, so a reset keeps them.
        instantOpen: true, decksUnlocked: true,
      });
    });

    // The list is hand-written here and the reset's is the store's
    // (keptThroughReset), so each is held to the other for every key a
    // shortfall can hold. A flag the reset starts to keep, or stops keeping,
    // fails here instead of coming back, or not, after another device's reset.
    it('puts back exactly what the store\'s reset keeps, for every key a shortfall holds', () => {
      const kept = Object.keys(keptThroughReset({
        ...useGameStore.getInitialState(), seasonKey: getCurrentSeason().key,
      }));
      for (const key of [...AMOUNTS, ...HELD_ONCE]) {
        expect(KEPT_THROUGH_RESET.includes(key), key).toBe(kept.includes(key));
      }
    });
  });
});
