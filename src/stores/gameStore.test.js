import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { useGameStore, ALL_CARDS, ACHIEVEMENTS, LAST_CALL_HP, SHOP_ITEMS, PACK_ODDS, PACK_SLOTS, rollRarity, DAILY_REWARDS, dailyClaimDay, keptThroughReset, STARTING_GEMS, SAVE_FIELDS, normalizeSave, serverCreditAt, boughtGemsShort } from './gameStore';
import { PARTY_DOOR_COINS, PARTY_PURSE_CAP } from '@/lib/partyDoor';
import { GRANT_PURSE_CAP } from '@/lib/coinGrants';
import { getCurrentSeason, getSeason } from '@/utils/season';
import { BATTLE_PASS_REWARDS } from '@/lib/battlePass';
import { NIGHTLY_MILESTONES, nightlyMilestone, nextNightlyMilestone } from '@/lib/dailyFight';
import { battleCoins } from '@/lib/battleCoins';
import { convenienceById } from '@/lib/convenience';
import { BONUS_COINS, BONUS_EVERY, STREAK_COINS, fullSellback, valueOfPull } from '@/lib/packEconomy';
import { resetToasts } from '@/components/ui/use-toast';

const get = () => useGameStore.getState();
const STORAGE_KEY = 'terrible-teddies-storage';
// The two PT403 refusals buy_convenience raises, as gemCharge.js hands them on.
const OWNED = { ok: false, reason: 'owned' };
const SHORT = { ok: false, reason: 'short' };

beforeEach(() => {
  localStorage.clear();
  // What the page is still waiting on from the account (the shortcut charges
  // sent and not yet answered) is module state beside the store, so putting
  // the state back does not forget it and a Binder space bought in one test
  // would count against the next one's pool. A reset does forget it, which is
  // all this call is for: the state is put back below.
  get().resetProgress();
  // Back to the state the store was created with, actions included. This
  // used to call resetProgress, which no longer wipes everything: it keeps
  // what the player paid for (gems, the season's Premium Pass, unopened gem
  // packs) and the claim ledgers, so it would carry those across tests.
  useGameStore.setState(useGameStore.getInitialState(), true);
});

afterEach(() => {
  vi.useRealTimers();
});

// A save that owns every card has been paid for owning them.
const FULL_BINDER_PAID = ['collect_20', 'collect_40', 'collect_55', 'collect_all', 'crew_5', 'hen_5', 'naughty_5'];

describe('leaderboard experience mapping', () => {
  // Mirrors Leaderboard.jsx's calculateLevel — a rival row derives its level
  // from players.experience this way. getLeaderboardExperience must round-trip
  // through it, or every rival reads as Level 1 (the bug: experience was never
  // written, so it stayed 0 → floor(0/100)+1 → 1).
  const calculateLevel = (experience) => Math.floor((experience || 0) / 100) + 1;

  it('round-trips the store level through the leaderboard formula', () => {
    for (const level of [1, 2, 5, 12, 40, 100]) {
      useGameStore.setState({ level, xp: 0 });
      const exp = get().getLeaderboardExperience();
      expect(calculateLevel(exp), `level ${level}`).toBe(level);
    }
  });

  it('within-level xp advances experience without crossing a level boundary', () => {
    useGameStore.setState({ level: 5, xp: 0 });
    const floor = get().getLeaderboardExperience();
    useGameStore.setState({ level: 5, xp: 10_000 }); // well past this level's need
    const high = get().getLeaderboardExperience();
    expect(high).toBeGreaterThan(floor);
    expect(calculateLevel(high)).toBe(5); // still Level 5, never bleeds into 6
  });

  it('never exceeds sync_player_level’s 10000 clamp', () => {
    useGameStore.setState({ level: 100, xp: 10_000 });
    expect(get().getLeaderboardExperience()).toBeLessThan(10_000);
  });
});

describe('currency primitives', () => {
  it('spendCoins succeeds only when affordable and never goes negative', () => {
    useGameStore.setState({ coins: 100 });
    expect(get().spendCoins(40)).toBe(true);
    expect(get().coins).toBe(60);
    expect(get().spendCoins(1000)).toBe(false);
    expect(get().coins).toBe(60);
  });

  it('spendGems succeeds only when affordable', () => {
    useGameStore.setState({ gems: 30 });
    expect(get().spendGems(30)).toBe(true);
    expect(get().gems).toBe(0);
    expect(get().spendGems(1)).toBe(false);
    expect(get().gems).toBe(0);
  });

  it('addGems ignores negative amounts (cannot be used to drain)', () => {
    useGameStore.setState({ gems: 10 });
    get().addGems(-100);
    expect(get().gems).toBe(10);
    get().addGems(5);
    expect(get().gems).toBe(15);
  });
});

describe('reconcileServerGems (closes the gem-respend exploit)', () => {
  it('credits a brand-new positive balance exactly once', () => {
    useGameStore.setState({ gems: 10, lastSyncedServerGems: 0 });
    get().reconcileServerGems(100);
    expect(get().gems).toBe(110);
    expect(get().lastSyncedServerGems).toBe(100);
    // Re-reading the same balance must not credit again.
    get().reconcileServerGems(100);
    expect(get().gems).toBe(110);
  });

  it('does NOT restore gems spent after a purchase', () => {
    useGameStore.setState({ gems: 10, lastSyncedServerGems: 0 });
    get().reconcileServerGems(100); // gems = 110, mark = 100
    get().spendGems(100);           // gems = 10
    expect(get().gems).toBe(10);
    get().reconcileServerGems(100); // re-login: server total unchanged
    expect(get().gems).toBe(10);    // exploit closed — not restored
  });

  // reverse_gem_purchase (migration 20260718000200) debits user_gems on a refund
  // or chargeback. It is the ONLY thing that moves the server total down —
  // every other writer is additive and spending never leaves the client — so a
  // negative delta means a payment was reversed and must reach the balance the
  // game actually spends from. It used to move only the high-water mark, which
  // left every clawed-back gem fully spendable.
  it('applies a refund/chargeback clawback to the spendable balance', () => {
    useGameStore.setState({ gems: 10, lastSyncedServerGems: 0 });
    get().reconcileServerGems(500);   // bought 500: gems 510, mark 500
    expect(get().gems).toBe(510);

    get().reconcileServerGems(0);     // charged back: server debits to 0
    expect(get().gems).toBe(10);      // only the 10 they earned in-game remain
    expect(get().lastSyncedServerGems).toBe(0);
  });

  it('floors the clawback at zero when the gems were already spent', () => {
    useGameStore.setState({ gems: 0, lastSyncedServerGems: 0 });
    get().reconcileServerGems(500);   // gems 500
    get().spendGems(450);             // gems 50
    get().reconcileServerGems(0);     // clawback of 500 against a balance of 50
    expect(get().gems).toBe(0);       // floored, exactly as the server's GREATEST(gems - v, 0)
  });

  // The floor alone made a reversal partial and the restore after a won
  // dispute whole: buy 550, spend 540, charge back (10 taken), win (550
  // back) ended at 550 gems with every pack still held. What the balance
  // cannot cover is owed, and the restore pays that first.
  it('a buy, spend, chargeback, won dispute leaves only what was never spent', () => {
    useGameStore.setState({ gems: 0, coins: 0, lastSyncedServerGems: 0 });
    get().reconcileServerGems(550);                       // bought 550
    expect(get().buyShopItem('legendary_pack').success).toBe(true);
    expect(get().buyShopItem('legendary_pack').success).toBe(true);
    expect(get().buyShopItem('premium_pack').success).toBe(true);
    expect(get().buyShopItem('coins_large').success).toBe(true);
    for (let i = 0; i < 4; i += 1) expect(get().buyShopItem('coins_small').success).toBe(true);
    // 8+8+4+50+40 = 110. The 440 left is what a won dispute gives back.
    expect(get().gems).toBe(440);
    expect(get().legendaryPacks).toBe(2);

    get().reconcileServerGems(0);                         // charged back
    expect([get().gems, get().gemDebt]).toEqual([0, 110]);

    get().reconcileServerGems(550);                       // dispute won
    expect([get().gems, get().gemDebt]).toEqual([440, 0]);
    expect(get().lastSyncedServerGems).toBe(550);
  });

  it('charges a shortcut once and does not raise a debt when the server agrees', () => {
    useGameStore.setState({ gems: 100, lastSyncedServerGems: 100, gemDebt: 0, instantOpen: false });
    expect(get().buyConvenience('instant_open')).toMatchObject({ ok: true });
    expect(get().gems).toBe(20);
    get().adoptConvenienceReceipt({ ok: true, charged: 80, balance: 20, replay: false }, 80);
    get().reconcileServerGems(20);
    expect(get().gems).toBe(20);
    expect(get().gemDebt).toBe(0);
    expect(get().instantOpen).toBe(true);
  });

  it('does not treat a lost convenience receipt as a chargeback', () => {
    useGameStore.setState({
      gems: 100, lastSyncedServerGems: 100, gemDebt: 0, instantOpen: false, pendingGemCharges: [],
    });
    expect(get().buyConvenience('instant_open')).toMatchObject({ ok: true });
    expect(get().pendingGemCharges).toEqual([80]);
    // The RPC committed and the response never arrived. The next reconcile
    // reads the same 80 the client already spent.
    get().reconcileServerGems(20);
    expect(get().gems).toBe(20);
    expect(get().gemDebt).toBe(0);
    expect(get().pendingGemCharges).toEqual([]);
    expect(get().lastSyncedServerGems).toBe(20);
  });

  // The walk skip's price falls by the hour, and the server prices it from
  // its own gate, so its receipt can come back a gem over or under the quote.
  describe('a shortcut charged other than it was quoted', () => {
    const walk = (gems) => useGameStore.setState({
      gems, gemDebt: 0, lastSyncedServerGems: 500, pendingGemCharges: [],
      crawlTimer: true, crawlGateUntil: Date.now() + 2.5 * 60 * 60 * 1000,
    });

    // The player confirmed 3. The gem over it is the house's to eat, and the
    // mark still follows what the server took.
    it('takes no more than the price the player confirmed', () => {
      walk(3);
      expect(get().skipCrawlTimer()).toMatchObject({ ok: true, gems: 3 });
      expect(get().gems).toBe(0);
      get().adoptConvenienceReceipt({ ok: true, charged: 4, balance: 496, replay: false }, 3);
      expect([get().gems, get().gemDebt]).toEqual([0, 0]);
      expect(get().pendingGemCharges).toEqual([]);
      expect(get().lastSyncedServerGems).toBe(496);
    });

    // Gems come in through creditGems, always, so what is owed is paid
    // first. Owed because something moved the save while the receipt was on
    // its way: a chargeback reconciled, another tab's save picked up.
    it('pays what is owed first with what was quoted but not charged', () => {
      walk(10);
      expect(get().skipCrawlTimer()).toMatchObject({ ok: true, gems: 3 });
      useGameStore.setState({ gems: 0, gemDebt: 40 });
      get().adoptConvenienceReceipt({ ok: true, charged: 2, balance: 498, replay: false }, 3);
      expect([get().gems, get().gemDebt]).toEqual([0, 39]);
      expect(get().pendingGemCharges).toEqual([]);

      // With nothing owed, it all reaches the balance. The mark is seeded
      // again, to what it was before this walk's 2 gems were taken: a receipt
      // moves it down by the charge and reads the balance against that. Left
      // at the 498 the step above ended on, the charge would take it to 496
      // and the balance would read as two gems of purchase to credit.
      useGameStore.setState({ gems: 7, gemDebt: 0, pendingGemCharges: [3], lastSyncedServerGems: 500 });
      get().adoptConvenienceReceipt({ ok: true, charged: 2, balance: 498, replay: false }, 3);
      expect([get().gems, get().gemDebt]).toEqual([8, 0]);
    });
  });

  // A receipt says what the server took, and the save settles by that amount,
  // never by the balance the receipt names. The balance is the whole purchased
  // pool, so it carries anything that landed in it since this save last read
  // it, and it can be older than what the save has reconciled since: copying
  // it paid a purchase twice in one order and never in the other. The mark
  // comes down by the charge; a purchase or a chargeback in the gap reaches
  // the save at the next reconcile, once. (gemReceipts.test.js tries the
  // receipts in every order, replays and sign-outs included.)
  describe('a shortcut receipt read against the pool', () => {
    const buy = (id, seed) => {
      useGameStore.setState({ gemDebt: 0, pendingGemCharges: [], ...seed });
      expect(get().buyConvenience(id)).toMatchObject({ ok: true });
    };

    it('moves the mark by the charge, and lets a purchase that landed in the gap arrive at the next reconcile', () => {
      buy('instant_open', { gems: 100, lastSyncedServerGems: 100 });
      expect(get().gems).toBe(20);
      // 180 gems were bought in the gap: the pool held 280 and lost 80.
      get().adoptConvenienceReceipt({ ok: true, charged: 80, balance: 200, replay: false }, 80);
      expect([get().gems, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([20, 20, []]);
      get().reconcileServerGems(200);
      expect([get().gems, get().lastSyncedServerGems]).toEqual([200, 200]);
      // The first bought gems to land bring the bonus deck slot, as any reconcile's do.
      expect([get().firstConvenience, get().bonusDeckSlot]).toEqual([true, true]);
    });

    it('credits at once what the server took past a mark that had never seen any gem bought', () => {
      // Earned gems, a mark of 0, and 160 bought in the gap: the shield took
      // 15 from the pool, so 145 is left. The 15 were bought gems this save
      // was never credited, so they land with the receipt (the mark cannot go
      // below zero) and the other 145 at the next reconcile.
      buy('streak_shield', { gems: 20, lastSyncedServerGems: 0 });
      expect(get().gems).toBe(5);
      get().adoptConvenienceReceipt({ ok: true, charged: 15, balance: 145, replay: false }, 15);
      expect([get().gems, get().lastSyncedServerGems]).toEqual([5 + 15, 0]);
      get().reconcileServerGems(145);
      expect([get().gems, get().lastSyncedServerGems]).toEqual([5 + 160, 145]);
    });

    it('applies a chargeback that landed in the gap at the next reconcile', () => {
      buy('streak_shield', { gems: 100, lastSyncedServerGems: 100 });
      expect(get().gems).toBe(85);
      // 50 gems were charged back in the gap: the pool lost them and the 15.
      get().adoptConvenienceReceipt({ ok: true, charged: 15, balance: 35, replay: false }, 15);
      expect([get().gems, get().lastSyncedServerGems]).toEqual([85, 85]);
      get().reconcileServerGems(35);
      expect([get().gems, get().gemDebt, get().lastSyncedServerGems]).toEqual([35, 0, 35]);
    });

    it('leaves a pool nothing happened to exactly where it was', () => {
      buy('instant_open', { gems: 500, lastSyncedServerGems: 500 });
      get().adoptConvenienceReceipt({ ok: true, charged: 80, balance: 420, replay: false }, 80);
      expect([get().gems, get().gemDebt, get().lastSyncedServerGems]).toEqual([420, 0, 420]);
    });

    // The answer is for the save that made the charge. A sign-out and a
    // sign-in on a shared device while it was on its way hands the save to
    // another account, and the answer in it is the first one's.
    it('drops an answer for another account\'s save', () => {
      useGameStore.setState({ ownerUserId: 'u-b', gems: 10, gemDebt: 0, lastSyncedServerGems: 0, pendingGemCharges: [80] });
      expect(get().adoptConvenienceReceipt({ ok: true, charged: 80, balance: 420, replay: false }, 80, 'u-a')).toBe(false);
      get().adoptConvenienceReceipt(OWNED, 80, 'u-a');
      expect([get().gems, get().gemDebt, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([10, 0, 0, [80]]);
      // Under the account that made the charge it applies: the 80 were bought
      // gems this save had not read yet, and they land with the receipt.
      expect(get().adoptConvenienceReceipt({ ok: true, charged: 80, balance: 420, replay: false }, 80, 'u-b')).toBe(true);
      expect([get().gems, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([90, 0, []]);
      get().reconcileServerGems(420);
      expect([get().gems, get().lastSyncedServerGems]).toEqual([510, 420]);
    });

    it('reads a receipt that does not say what it charged as having charged the quote', () => {
      buy('instant_open', { gems: 100, lastSyncedServerGems: 100 });
      get().adoptConvenienceReceipt({ ok: true, balance: 20 }, 80);
      expect([get().gems, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([20, 20, []]);
    });

    it('ignores what is not an answer at all', () => {
      buy('instant_open', { gems: 100, lastSyncedServerGems: 100 });
      for (const answer of [null, undefined, {}, { ok: 'yes' }, { charged: 80, balance: 20 }]) {
        expect(get().adoptConvenienceReceipt(answer, 80), JSON.stringify(answer)).toBe(false);
      }
      expect([get().gems, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([20, 100, [80]]);
    });
  });

  // buy_convenience refuses a shortcut the account already holds (PT403,
  // after the nonce was checked, so on a later day) and one the purchased
  // pool cannot pay for; syncConvenience hands the store both as answers. In
  // neither did the server take a gem.
  describe('a shortcut the server charged nothing for', () => {
    const bought = (seed = {}) => {
      useGameStore.setState({
        gems: 500, gemDebt: 0, instantOpen: false, pendingGemCharges: [], lastSyncedServerGems: 0, ...seed,
      });
      expect(get().buyConvenience('instant_open')).toMatchObject({ ok: true });
      expect([get().instantOpen, get().pendingGemCharges]).toEqual([true, [80]]);
    };

    // A reset used to clear the flags, so a player who had reset bought what
    // the account already held, and was charged here and nowhere else.
    it('gives the quote back when the account already holds it, and keeps the unlock', () => {
      bought();
      expect(get().gems).toBe(420);
      get().adoptConvenienceReceipt(OWNED, 80);
      expect([get().gems, get().gemDebt, get().instantOpen, get().pendingGemCharges]).toEqual([500, 0, true, []]);
      // The pool was not touched: nothing was charged there.
      expect(get().lastSyncedServerGems).toBe(0);
    });

    it('pays what is owed first with the quote it gives back', () => {
      bought({ gems: 80 });
      // A chargeback reconciled while the answer was on its way.
      useGameStore.setState({ gems: 0, gemDebt: 30 });
      get().adoptConvenienceReceipt(OWNED, 80);
      expect([get().gems, get().gemDebt]).toEqual([50, 0]);
    });

    it('takes the pending charge off, and no other', () => {
      bought();
      useGameStore.setState({ pendingGemCharges: [15, 80] });
      get().adoptConvenienceReceipt(OWNED, 80);
      expect(get().pendingGemCharges).toEqual([15]);
    });

    // What was spent was earned, which never joins the pool, so the server
    // took nothing. The spend and its effect stand, as they do when no answer
    // comes; only the pending charge goes, because nothing will ever apply
    // it and a later drop in the pool must not be put down to it.
    it('keeps the spend and the effect when the pool could not pay, and drops only the pending charge', () => {
      bought();
      expect(get().gems).toBe(420);
      get().adoptConvenienceReceipt(SHORT, 80);
      expect([get().gems, get().instantOpen, get().pendingGemCharges, get().lastSyncedServerGems]).toEqual([420, true, [], 0]);
      // So a real clawback of the same size is a clawback, not that spend.
      useGameStore.setState({ lastSyncedServerGems: 80 });
      get().reconcileServerGems(0);
      expect([get().gems, get().gemDebt]).toEqual([340, 0]);
    });
  });

  // Binder space is the one shortcut the server enforces, and it takes its
  // price from the purchased pool (user_gems), which the gems a win earns
  // never join. Bought with earned gems it is a charge here for a flag the
  // server will not honour, so it is refused before any gem is taken.
  describe('Binder space and the purchased pool', () => {
    const storage = convenienceById('storage');

    it('is refused, and nothing is taken, when the pool cannot pay for it', () => {
      useGameStore.setState({ gems: 500, lastSyncedServerGems: 0, storageUnlocked: false, pendingGemCharges: [] });
      expect(get().buyConvenience('storage')).toEqual({ ok: false, reason: 'pool' });
      expect([get().gems, get().storageUnlocked, get().pendingGemCharges]).toEqual([500, false, []]);
    });

    it('is sold once the pool covers the price to the gem', () => {
      useGameStore.setState({ gems: 500, lastSyncedServerGems: storage.gems - 1, storageUnlocked: false, pendingGemCharges: [] });
      expect(get().buyConvenience('storage')).toEqual({ ok: false, reason: 'pool' });
      useGameStore.setState({ lastSyncedServerGems: storage.gems });
      expect(get().buyConvenience('storage')).toEqual({ ok: true });
      expect([get().gems, get().storageUnlocked, get().pendingGemCharges]).toEqual([500 - storage.gems, true, [storage.gems]]);
    });

    it('says short before pool, and owned before either', () => {
      useGameStore.setState({ gems: storage.gems - 1, lastSyncedServerGems: 0, storageUnlocked: false });
      expect(get().buyConvenience('storage')).toEqual({ ok: false, reason: 'short' });
      useGameStore.setState({ gems: 500, storageUnlocked: true });
      expect(get().buyConvenience('storage')).toEqual({ ok: false, reason: 'owned' });
      expect(get().gems).toBe(500);
    });

    // The others are effects this device applies by itself, so what was
    // earned still buys them.
    it('does not hold the other shortcuts to the pool', () => {
      useGameStore.setState({ gems: 500, lastSyncedServerGems: 0, pendingGemCharges: [] });
      for (const id of ['instant_open', 'deck_slots', 'streak_shield']) {
        expect(get().buyConvenience(id), id).toEqual({ ok: true });
      }
      expect(get().gems).toBe(500 - 80 - 40 - 15);
    });

    it('is the same answer the shop draws its tile from', () => {
      const asks = (mark, id) => boughtGemsShort({ lastSyncedServerGems: mark }, convenienceById(id));
      expect(asks(0, 'storage')).toBe(true);
      expect(asks(storage.gems - 1, 'storage')).toBe(true);
      expect(asks(storage.gems, 'storage')).toBe(false);
      expect(asks(undefined, 'storage')).toBe(true);
      expect(asks(Number.NaN, 'storage')).toBe(true);
      expect(asks(0, 'instant_open')).toBe(false);
      expect(boughtGemsShort({ lastSyncedServerGems: 0 }, null)).toBe(false);
    });

    // The mark can say the pool covers it and the account still say no: a
    // reversal this save has not read yet took the pool below the price, or a
    // second charge landed ahead of this one. buy_convenience then took
    // nothing and records no unlock, so the gems this save took go back and
    // the flag goes with them; with the flag kept the player paid, here, for
    // a binder the server caps. (shortcutReceipts.test.js pins the same
    // through the wiring, and the notice that says so.)
    describe('when the account says the pool was short after all', () => {
      // The notice goes through the real toast here; take it off the line so
      // the next test starts with the spot and the line empty.
      afterEach(() => { resetToasts(); });

      const bought = (seed = {}) => {
        useGameStore.setState({
          gems: 500, gemDebt: 0, storageUnlocked: false, pendingGemCharges: [], lastSyncedServerGems: storage.gems, ...seed,
        });
        const before = get().gems;
        expect(get().buyConvenience('storage')).toEqual({ ok: true });
        expect([get().gems, get().storageUnlocked, get().pendingGemCharges]).toEqual([before - storage.gems, true, [storage.gems]]);
      };
      const refused = (forUserId = null, sku = 'storage') => get().adoptConvenienceReceipt(SHORT, storage.gems, forUserId, sku);

      it('gives the quote back, takes the unlock back, and leaves the mark to the next reconcile', () => {
        bought();
        refused();
        expect([get().gems, get().gemDebt, get().storageUnlocked, get().pendingGemCharges]).toEqual([500, 0, false, []]);
        // The answer says the pool was short, not by how much.
        expect(get().lastSyncedServerGems).toBe(storage.gems);
      });

      it('pays what is owed first with the quote it gives back', () => {
        bought({ gems: storage.gems });
        // A chargeback reconciled while the answer was on its way.
        useGameStore.setState({ gems: 0, gemDebt: 20 });
        refused();
        expect([get().gems, get().gemDebt, get().storageUnlocked]).toEqual([storage.gems - 20, 0, false]);
      });

      it('takes the pending charge off, and no other', () => {
        bought();
        useGameStore.setState({ pendingGemCharges: [15, storage.gems] });
        refused();
        expect(get().pendingGemCharges).toEqual([15]);
      });

      // The server enforces Binder space and nothing else, so it is the only
      // answer that undoes a purchase; the rest keep the spend and the effect
      // (a shortcut the server charged nothing for, above), the walk skip
      // and the quest reroll included.
      it('is for Binder space alone', () => {
        for (const sku of [null, 'instant_open', 'deck_slots', 'streak_shield', 'crawl_skip', 'quest_reroll']) {
          useGameStore.setState({ gems: 420, gemDebt: 0, storageUnlocked: true, pendingGemCharges: [storage.gems] });
          refused(null, sku);
          expect([get().gems, get().gemDebt, get().storageUnlocked, get().pendingGemCharges], String(sku)).toEqual([420, 0, true, []]);
        }
      });

      it('drops a refusal read for another account\'s save', () => {
        bought({ ownerUserId: 'u-b' });
        refused('u-a');
        expect([get().gems, get().storageUnlocked, get().pendingGemCharges]).toEqual([500 - storage.gems, true, [storage.gems]]);
        // Under the account that made the charge it applies.
        refused('u-b');
        expect([get().gems, get().storageUnlocked, get().pendingGemCharges]).toEqual([500, false, []]);
      });
    });
  });

  it('takes what is owed from earned gems too, before any reach the balance', () => {
    useGameStore.setState({ gems: 0, lastSyncedServerGems: 0 });
    get().reconcileServerGems(500);
    get().spendGems(460);
    get().reconcileServerGems(0);                         // 40 left, 460 owed
    expect([get().gems, get().gemDebt]).toEqual([0, 460]);
    get().addGems(100);                                   // a challenge's gems
    expect([get().gems, get().gemDebt]).toEqual([0, 360]);
    get().grantReward({ type: 'gems', amount: 400 });     // a Battle Pass tier's
    expect([get().gems, get().gemDebt]).toEqual([40, 0]);
    // A login reward goes the same way: the first day that pays more gems
    // than are owed, reached by a streak that ended yesterday.
    const day = DAILY_REWARDS.findIndex((r) => r.gems > 5) + 1;
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    useGameStore.setState({ gemDebt: 5, consecutiveLogins: day - 1, lastLoginDate: yesterday.toDateString() });
    get().checkDailyLogin();
    expect(get().gemDebt).toBe(0);
    expect(get().gems).toBe(40 + DAILY_REWARDS[day - 1].gems - 5);
  });

  it('carries what is owed in the save, never as a negative', () => {
    // A field of initialState, so persist and the cloud save (CLOUD_FIELDS)
    // carry it with the gems it belongs to.
    expect(SAVE_FIELDS).toContain('gemDebt');
    expect(normalizeSave({ gemDebt: 120 }).gemDebt).toBe(120);
    expect(normalizeSave({ gemDebt: -50 }).gemDebt).toBe(0);
    expect(normalizeSave({ gemDebt: 'x' }).gemDebt).toBe(0);
    expect(normalizeSave({}).gemDebt).toBe(0);
  });

  // What a purchase screen needs to say "540 of these paid what was owed":
  // with gems owed the counter rises by less than the purchase, and the
  // credit that carried it is often App's login sync, not the screen's own.
  it('records how the credit that reached a server balance was split', () => {
    useGameStore.setState({ gems: 0, gemDebt: 540, lastSyncedServerGems: 7000, ownerUserId: 'u-1' });
    get().reconcileServerGems(7550);
    expect([get().gems, get().gemDebt]).toEqual([10, 0]);
    expect(serverCreditAt(7550)).toEqual({ toDebt: 540, toBalance: 10 });
    // A second reconcile at the same balance adds nothing and keeps the record.
    get().reconcileServerGems(7550);
    expect(serverCreditAt(7550)).toEqual({ toDebt: 540, toBalance: 10 });
    // Asked about another balance, or for another account's save: nothing.
    expect(serverCreditAt(7551)).toBeNull();
    useGameStore.setState({ ownerUserId: 'u-2' });
    expect(serverCreditAt(7550)).toBeNull();
    useGameStore.setState({ ownerUserId: 'u-1' });
    // With nothing owed, all of it reaches the balance.
    get().reconcileServerGems(8050);
    expect(serverCreditAt(8050)).toEqual({ toDebt: 0, toBalance: 500 });
  });

  it('keeps adding to what is owed across reversals', () => {
    useGameStore.setState({ gems: 0, lastSyncedServerGems: 0 });
    get().reconcileServerGems(1000);
    get().spendGems(1000);
    get().reconcileServerGems(500);                       // one payment reversed
    get().reconcileServerGems(0);                         // and the other
    expect([get().gems, get().gemDebt]).toEqual([0, 1000]);
  });

  it('does not let a buy-chargeback cycle net free gems on repeat', () => {
    useGameStore.setState({ gems: 0, lastSyncedServerGems: 0 });
    get().reconcileServerGems(500);   // buy
    get().reconcileServerGems(0);     // chargeback
    expect(get().gems).toBe(0);
    get().reconcileServerGems(500);   // buy again
    expect(get().gems).toBe(500);     // 500, not 1000
    get().reconcileServerGems(0);
    expect(get().gems).toBe(0);
  });

  // A shared device on a slow connection: player A's balance request is still
  // in flight when A signs out and B signs in. bindToUser(B) wipes the save;
  // A's response then resolves. Unguarded it credited B with the gems A paid
  // for and set B's mark to A's total, so B's own purchase then credited
  // nothing — "paid real money and received nothing", the exact failure
  // bindToUser exists to prevent, reintroduced through the async tail.
  it('drops a balance that was read for a different account', () => {
    const A = '11111111-1111-4111-8111-111111111111';
    const B = '22222222-2222-4222-8222-222222222222';

    useGameStore.setState({ ownerUserId: A, gems: 0, lastSyncedServerGems: 0 });
    get().bindToUser(B);                    // A signs out, B signs in — save wiped
    expect(get().ownerUserId).toBe(B);

    // B's save is fresh, so it holds the starting grant and nothing else.
    const fresh = get().gems;

    get().reconcileServerGems(500, A);      // A's in-flight response lands late
    expect(get().gems).toBe(fresh);         // B is not handed A's purchase
    expect(get().lastSyncedServerGems).toBe(0);   // ...nor A's high-water mark

    get().reconcileServerGems(500, B);      // B's own purchase still credits
    expect(get().gems).toBe(fresh + 500);
  });

  it('still applies a balance read for the current owner', () => {
    const A = '11111111-1111-4111-8111-111111111111';
    useGameStore.setState({ ownerUserId: A, gems: 10, lastSyncedServerGems: 0 });
    get().reconcileServerGems(100, A);
    expect(get().gems).toBe(110);
  });

  // PurchaseSuccess calls this with one argument; the guard must not change
  // behaviour when no account is named.
  it('applies unguarded when no account is passed', () => {
    useGameStore.setState({ ownerUserId: 'someone', gems: 0, lastSyncedServerGems: 0 });
    get().reconcileServerGems(250);
    expect(get().gems).toBe(250);
  });

  it('credits only the delta on a second purchase', () => {
    useGameStore.setState({ gems: 0, lastSyncedServerGems: 0 });
    get().reconcileServerGems(100); // +100
    get().reconcileServerGems(150); // +50 only
    expect(get().gems).toBe(150);
    expect(get().lastSyncedServerGems).toBe(150);
  });

  // This used to assert the opposite — "a downward server move only tracks the
  // mark, never debits" — and that assertion was correct when it was written on
  // 2026-06-27, next to a source comment reading "Server total moved down
  // (shouldn't happen)". reverse_gem_purchase landed on 2026-07-18 and made it
  // happen on purpose, on every refund and every chargeback. The test was never
  // revisited, so for three weeks it actively defended the hole the migration
  // was written to close. A partial debit is the ordinary shape of that event:
  // the player bought 150, earned 50 in-game, and had 30 of the purchase
  // reversed.
  it('debits a partial reversal and leaves in-game earnings alone', () => {
    useGameStore.setState({ gems: 200, lastSyncedServerGems: 150 });
    get().reconcileServerGems(120);
    expect(get().gems).toBe(170);
    expect(get().lastSyncedServerGems).toBe(120);
  });

  it('ignores non-numeric input', () => {
    useGameStore.setState({ gems: 10, lastSyncedServerGems: 0 });
    get().reconcileServerGems(null);
    get().reconcileServerGems(NaN);
    expect(get().gems).toBe(10);
    expect(get().lastSyncedServerGems).toBe(0);
  });
});

describe('reconcilePartyDoor', () => {
  it('credits the rise in the server purse once, and not a made-up total', () => {
    useGameStore.setState({ coins: 500, lastSyncedPartyCoins: 0, ownerUserId: 'u-1' });
    get().reconcilePartyDoor(PARTY_DOOR_COINS, 'u-1');
    expect(get().coins).toBe(500 + PARTY_DOOR_COINS);
    expect(get().lastSyncedPartyCoins).toBe(PARTY_DOOR_COINS);
    get().reconcilePartyDoor(PARTY_DOOR_COINS, 'u-1');
    expect(get().coins).toBe(500 + PARTY_DOOR_COINS);
    get().reconcilePartyDoor(PARTY_DOOR_COINS * 2, 'u-1');
    expect(get().coins).toBe(500 + PARTY_DOOR_COINS * 2);
    get().reconcilePartyDoor(PARTY_PURSE_CAP + PARTY_DOOR_COINS, 'u-1');
    get().reconcilePartyDoor(7, 'u-1');
    get().reconcilePartyDoor(PARTY_DOOR_COINS, 'someone-else');
    expect(get().coins).toBe(500 + PARTY_DOOR_COINS * 2);
  });

  it('does not pay the same doors again after a reset', () => {
    useGameStore.setState({ coins: 500, lastSyncedPartyCoins: 0 });
    get().reconcilePartyDoor(PARTY_DOOR_COINS * 3);
    get().resetProgress();
    const after = get().coins;
    get().reconcilePartyDoor(PARTY_DOOR_COINS * 3);
    expect(get().coins).toBe(after);
    expect(get().lastSyncedPartyCoins).toBe(PARTY_DOOR_COINS * 3);
  });

  it('repairs a forged mark down to whole doors', () => {
    const saved = normalizeSave({ lastSyncedPartyCoins: 50, coins: 10 });
    expect(saved.lastSyncedPartyCoins).toBe(PARTY_DOOR_COINS);
    expect(normalizeSave({ lastSyncedPartyCoins: 99999 }).lastSyncedPartyCoins).toBe(PARTY_PURSE_CAP);
  });
});

describe('reconcileCoinGrants', () => {
  it('credits a server purse once and ignores a forged total', () => {
    useGameStore.setState({ coins: 500, lastSyncedGrantCoins: 0, ownerUserId: 'u-1' });
    expect(get().reconcileCoinGrants(50, 'u-1')).toBe(50);
    expect(get().coins).toBe(550);
    expect(get().reconcileCoinGrants(50, 'u-1')).toBe(0);
    expect(get().coins).toBe(550);
    expect(get().reconcileCoinGrants(999999, 'u-1')).toBe(0);
    expect(get().reconcileCoinGrants(12.5, 'u-1')).toBe(0);
    expect(get().reconcileCoinGrants(90, 'someone-else')).toBe(0);
    expect(get().coins).toBe(550);
  });

  it('adds only what the claim behind the purse has not paid, and notes the whole of it', () => {
    useGameStore.setState({ coins: 575, lastSyncedGrantCoins: 0 });
    expect(get().reconcileCoinGrants(50, null, { already: 75 })).toBe(0);
    expect(get()).toMatchObject({ coins: 575, lastSyncedGrantCoins: 50 });
    expect(get().reconcileCoinGrants(200, null, { already: 100 })).toBe(50);
    expect(get()).toMatchObject({ coins: 625, lastSyncedGrantCoins: 200 });
  });

  it('does not pay the same grants again after a reset', () => {
    useGameStore.setState({ coins: 500, lastSyncedGrantCoins: 0 });
    get().reconcileCoinGrants(80);
    get().resetProgress();
    const after = get().coins;
    get().reconcileCoinGrants(80);
    expect(get().coins).toBe(after);
    expect(get().lastSyncedGrantCoins).toBe(80);
  });

  it('caps a forged mark', () => {
    expect(normalizeSave({ lastSyncedGrantCoins: 999999 }).lastSyncedGrantCoins).toBe(GRANT_PURSE_CAP);
    expect(normalizeSave({ lastSyncedGrantCoins: -4 }).lastSyncedGrantCoins).toBe(0);
  });
});

describe('addCards — collection growth and duplicate refunds', () => {
  it('adds only new cards and leaves coins unchanged for all-new pulls', () => {
    useGameStore.setState({ ownedCards: [1], coins: 0 });
    const refund = get().addCards([2, 3]);
    expect(get().ownedCards).toEqual([1, 2, 3]);
    expect(refund).toBe(0);
    expect(get().coins).toBe(0);
  });

  it('refunds duplicates as coins by rarity instead of discarding them', () => {
    // id 1 = common (10), id 20 = legendary (150)
    useGameStore.setState({ ownedCards: [1, 20], coins: 0 });
    const refund = get().addCards([1, 20]);
    expect(refund).toBe(160);
    expect(get().coins).toBe(160);
    expect(get().ownedCards).toEqual([1, 20]); // unchanged
  });

  it('does not double-count a duplicate that appears twice in one grant', () => {
    useGameStore.setState({ ownedCards: [], coins: 0 });
    // Two copies of id 2 in the same call: first is new, second is a dup.
    const refund = get().addCards([2, 2]);
    expect(get().ownedCards).toEqual([2]);
    expect(refund).toBe(get().coins);
    expect(refund).toBeGreaterThan(0);
  });
});

describe('setCurrentDeck only admits owned cards', () => {
  it('filters out unowned ids', () => {
    useGameStore.setState({ ownedCards: [1, 2, 3] });
    get().setCurrentDeck([1, 2, 99, 100]);
    expect(get().currentDeck).toEqual([1, 2]);
  });
});

describe('openCardPack atomicity', () => {
  it('returns null and changes nothing when no packs are owned', () => {
    useGameStore.setState({ cardPacks: 0, premiumPacks: 0, legendaryPacks: 0 });
    expect(get().openCardPack('regular')).toBeNull();
  });

  it('consumes exactly one regular pack and pulls 5 cards', () => {
    useGameStore.setState({ cardPacks: 1, premiumPacks: 0, legendaryPacks: 0 });
    const { cards } = get().openCardPack('regular');
    expect(cards).toHaveLength(5);
    expect(get().cardPacks).toBe(0);
  });

  it('legendary pack pulls 10 cards on the shared table and consumes one', () => {
    useGameStore.setState({ cardPacks: 0, premiumPacks: 0, legendaryPacks: 1 });
    const { cards } = get().openCardPack('legendary');
    expect(cards).toHaveLength(10);
    expect(PACK_SLOTS.legendary.first).toBe('standard');
    expect(get().legendaryPacks).toBe(0);
  });

  it('reports the coin refund for duplicate pulls', () => {
    // Own every card, so all 5 pulls are duplicates and each refunds coins.
    useGameStore.setState({
      cardPacks: 1, premiumPacks: 0, legendaryPacks: 0,
      ownedCards: ALL_CARDS.map(c => c.id), coins: 0,
      completedAchievements: FULL_BINDER_PAID,
    });
    const { cards, dupeCoins, bonusCoins, streakCoins } = get().openCardPack('regular');
    expect(cards).toHaveLength(5);
    expect(dupeCoins).toBe(valueOfPull(cards, 0));
    expect(get().coins).toBe(dupeCoins + bonusCoins + streakCoins);
  });

  // Every sixth pack pays a bonus and the day's first pack pays the login
  // streak. Both went into the duplicates' figure, so five new cards said
  // "+6 coins for the usuals" and a sixth pack that was all new said +72.
  describe('says what each coin was for', () => {
    const FIVE_NEW = [70, 71, 72, 73, 74];
    const open = (packOpens, packStreakDay) => {
      globalThis.__TEDDIES_PACK_SCRIPT = [...FIVE_NEW];
      useGameStore.setState({
        cardPacks: 1, premiumPacks: 0, legendaryPacks: 0, ownedCards: [1, 2, 3], coins: 0, packCoinBack: 0,
        packOpens, packStreakDay, consecutiveLogins: 1,
      });
      return get().openCardPack('regular');
    };
    afterEach(() => { delete globalThis.__TEDDIES_PACK_SCRIPT; });

    it("the day's first pack of five new cards sold no duplicate", () => {
      const pull = open(0, null);
      expect(pull.cards.every((card) => card.isNew)).toBe(true);
      expect(pull).toMatchObject({ dupeCoins: 0, bonusCoins: 0, streakCoins: STREAK_COINS[1] });
      expect(get().coins).toBe(STREAK_COINS[1]);
      expect(get().packCoinBack).toBe(STREAK_COINS[1]);
    });

    it('every sixth pack has a bonus of its own', () => {
      const pull = open(BONUS_EVERY - 1, new Date().toDateString());
      expect(pull).toMatchObject({ dupeCoins: 0, bonusCoins: BONUS_COINS, streakCoins: 0 });
      expect(get().coins).toBe(BONUS_COINS);
    });

    it("a pack the server rolled is told apart by the receipt's bonus", () => {
      useGameStore.setState({ cardPacks: 1, ownedCards: [1, 2, 3], coins: 0, packCoinBack: 0 });
      const pull = get().applyServerPack('regular', {
        card_ids: ['1', '70', '71', '72', '73'], kept_ids: ['70', '71', '72', '73'], coins: 87, bonus: 72, pity: 0,
      });
      expect(pull).toMatchObject({ dupeCoins: 15, bonusCoins: 72, streakCoins: 0 });
      expect(get().coins).toBe(87);
      expect(get().packCoinBack).toBe(87);
    });
  });

  // The account's ledger outlives a reset, so every card the reset took off
  // the page came out of a pack as a repeat it had sold, and never came back.
  it('a pack after a reset puts back a card the account still lists', () => {
    const price = (id) => fullSellback(ALL_CARDS.find((card) => card.id === id).rarity);
    const coins = price(1) + 2 * price(70) + price(71);
    const receipt = { card_ids: ['1', '70', '70', '71', '72'], kept_ids: ['72'], coins, bonus: 0, pity: 0 };
    useGameStore.setState({ ownedCards: [1, 70, 71], coins: 0 });
    get().resetProgress();
    useGameStore.setState({ ownedCards: [1], coins: 0, cardPacks: 2, weekNewCards: 0 });
    const pull = get().applyServerPack('regular', receipt);
    expect(pull.cards.map((card) => card.isNew)).toEqual([false, true, false, true, true]);
    expect(get().ownedCards).toEqual([1, 70, 71, 72]);
    expect(get().weekNewCards).toBe(3);
    // The card or its coins, never both.
    expect(pull.dupeCoins).toBe(price(1) + price(70));
    expect(get().packCoinBack).toBe(price(1) + price(70));

    // The same cards again are repeats, and paid as the receipt says.
    const again = get().applyServerPack('regular', { ...receipt, kept_ids: [], coins: coins + price(72) });
    expect(again.cards.some((card) => card.isNew)).toBe(false);
    expect(again.dupeCoins).toBe(coins + price(72));
  });

  it('keeps a full binder full, and gives a card the page has not got in place of its coins', () => {
    const sold = { card_ids: ['70'], kept_ids: [], coins: 15, bonus: 0, pity: 0 };
    const full = ALL_CARDS.filter((card) => card.id !== 70).slice(0, 36).map((card) => card.id);
    useGameStore.setState({ ownedCards: full, resetCount: 1, totalWins: 0, storageUnlocked: false, coins: 0, cardPacks: 1 });
    expect(get().applyServerPack('regular', sold)).toMatchObject({ cards: [{ id: 70, isNew: false }], dupeCoins: 15 });
    expect(get().ownedCards).toEqual(full);

    // Never reset: the save was switched for a backup that lacks the card.
    useGameStore.setState({ ownedCards: [1], resetCount: 0, coins: 0, cardPacks: 1 });
    expect(get().applyServerPack('regular', sold)).toMatchObject({ cards: [{ id: 70, isNew: true }], dupeCoins: 0 });
    expect(get().ownedCards).toEqual([1, 70]);
    expect(get().coins).toBe(0);
  });

  it('two rapid opens of a single pack cannot both succeed (no negative counter)', () => {
    useGameStore.setState({ cardPacks: 1, premiumPacks: 0, legendaryPacks: 0 });
    const a = get().openCardPack('regular');
    const b = get().openCardPack('regular');
    expect(a).not.toBeNull();
    expect(b).toBeNull();
    expect(get().cardPacks).toBe(0);
  });

  it('falls back to any available pack when the requested type is empty', () => {
    useGameStore.setState({ cardPacks: 0, premiumPacks: 1, legendaryPacks: 0 });
    const pulled = get().openCardPack('regular');
    expect(pulled).not.toBeNull();
    expect(get().premiumPacks).toBe(0);
  });
});

// The posted odds are rendered from PACK_ODDS, so these pin that the roll
// reads the same table — retune it and the pulls follow, with no second copy
// of the thresholds anywhere to fall out of step.
describe('pack odds: openCardPack rolls on PACK_ODDS', () => {
  const restore = [];
  const retune = (key, table) => {
    restore.push([key, PACK_ODDS[key]]);
    PACK_ODDS[key] = table;
  };
  afterEach(() => {
    while (restore.length) {
      const [key, table] = restore.pop();
      PACK_ODDS[key] = table;
    }
  });

  it('walks the cumulative weights, best rarity first', () => {
    // The same cut points the hand-written thresholds had: 1 / 6 / 21 / 51.
    const std = PACK_ODDS.standard;
    expect(rollRarity(std, 0.99)).toBe('legendary');
    expect(rollRarity(std, 1)).toBe('epic');
    expect(rollRarity(std, 5.99)).toBe('epic');
    expect(rollRarity(std, 6)).toBe('rare');
    expect(rollRarity(std, 20.99)).toBe('rare');
    expect(rollRarity(std, 21)).toBe('uncommon');
    expect(rollRarity(std, 50.99)).toBe('uncommon');
    expect(rollRarity(std, 51)).toBe('common');
    expect(rollRarity(std, 99.99)).toBe('common');
  });

  it('every table sums to 100, so each weight IS its posted percentage', () => {
    for (const [key, table] of Object.entries(PACK_ODDS)) {
      expect(table.reduce((n, [, w]) => n + w, 0), key).toBe(100);
    }
  });

  it('a retuned standard table changes what a standard pack pulls', () => {
    retune('standard', [['epic', 100]]);
    useGameStore.setState({ cardPacks: 1, premiumPacks: 0, legendaryPacks: 0 });
    const { cards } = get().openCardPack('regular');
    expect(cards.map((c) => c.rarity)).toEqual(Array(PACK_SLOTS.regular.size).fill('epic'));
  });

  it('a premium pack rolls the same table as a card pack', () => {
    retune('standard', [['common', 100]]);
    useGameStore.setState({ cardPacks: 0, premiumPacks: 1, legendaryPacks: 0 });
    const { cards } = get().openCardPack('premium');
    expect(cards.every((c) => c.rarity === 'common')).toBe(true);
  });

  it('pack sizes come from PACK_SLOTS', () => {
    for (const type of ['regular', 'premium', 'legendary']) {
      useGameStore.setState({ cardPacks: 0, premiumPacks: 0, legendaryPacks: 0, [{ regular: 'cardPacks', premium: 'premiumPacks', legendary: 'legendaryPacks' }[type]]: 1 });
      expect(get().openCardPack(type).cards).toHaveLength(PACK_SLOTS[type].size);
    }
  });
});

describe('claimChallenge is atomic / idempotent', () => {
  it('returns true the first time and false on re-claim', () => {
    expect(get().claimChallenge('d1')).toBe(true);
    expect(get().claimedChallenges).toContain('d1');
    expect(get().claimChallenge('d1')).toBe(false);
    expect(get().claimedChallenges.filter(id => id === 'd1')).toHaveLength(1);
  });
});

describe('syncSeason — battle pass rollover', () => {
  it('grandfathers un-stamped progress only while Season 1 is still current', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-15T12:00:00Z'));
    useGameStore.setState({ seasonKey: null, seasonXP: 400, hasBattlePassPremium: true });
    get().syncSeason();
    expect(get().seasonKey).toBe('season-1');
    expect(get().seasonXP).toBe(400); // grandfathered, not reset
    expect(get().hasBattlePassPremium).toBe(true);
  });

  it('resets un-stamped LEGACY progress once the calendar is past Season 1', () => {
    // A pre-rollover save (seasonKey null) whose progress was earned under the
    // original hardcoded Season 1, loaded during Season 2 — the progress must
    // NOT attach to the new season (instant tiers + carried-over premium).
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-04T12:00:00Z'));
    useGameStore.setState({
      seasonKey: null,
      seasonXP: 2700,
      hasBattlePassPremium: true,
      claimedBattlePassRewards: { free: [1], premium: [1] },
    });
    get().syncSeason();
    expect(get().seasonKey).toBe('season-2');
    expect(get().seasonXP).toBe(0);
    expect(get().hasBattlePassPremium).toBe(false);
    expect(get().claimedBattlePassRewards).toEqual({ free: [], premium: [] });
  });

  it('stamps a fresh player (no progress) without a pointless reset', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-04T12:00:00Z'));
    useGameStore.setState({ seasonKey: null, seasonXP: 0, hasBattlePassPremium: false });
    get().syncSeason();
    expect(get().seasonKey).toBe('season-2');
  });

  it('resets progress, claims, and premium when the season advances', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-15T12:00:00Z'));
    get().syncSeason(); // stamps season-1
    useGameStore.setState({
      seasonXP: 1500,
      hasBattlePassPremium: true,
      claimedBattlePassRewards: { free: [1, 2, 3], premium: [1, 2] },
    });

    vi.setSystemTime(new Date('2026-07-04T12:00:00Z')); // season-2
    get().syncSeason();
    expect(get().seasonKey).toBe('season-2');
    expect(get().seasonXP).toBe(0);
    expect(get().hasBattlePassPremium).toBe(false);
    expect(get().claimedBattlePassRewards).toEqual({ free: [], premium: [] });
  });

  it('is a no-op within the same season', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-04T12:00:00Z'));
    get().syncSeason();
    useGameStore.setState({ seasonXP: 300 });
    get().syncSeason();
    expect(get().seasonXP).toBe(300);
  });

  it('addXP rolls the season before crediting, so XP lands in the new season', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-15T12:00:00Z'));
    get().syncSeason();
    useGameStore.setState({ seasonXP: 1500, xp: 0, level: 1 });

    vi.setSystemTime(new Date('2026-07-04T12:00:00Z'));
    get().addXP(50);
    expect(get().seasonKey).toBe('season-2');
    expect(get().seasonXP).toBe(50); // reset to 0, then credited 50
  });
});

describe('claimBattlePassReward is atomic per tier/track with store-side eligibility', () => {
  it('blocks a second claim of the same tier+track', () => {
    get().syncSeason(); // stamp the current season before granting progress
    useGameStore.setState({ hasBattlePassPremium: true });
    expect(get().claimBattlePassReward(3, false)).toBe(true);
    expect(get().claimBattlePassReward(3, false)).toBe(false);
    // The premium track of the same tier is independent.
    expect(get().claimBattlePassReward(3, true)).toBe(true);
  });

  it('rejects claims above the earned XP and premium claims without the pass', () => {
    get().syncSeason();
    useGameStore.setState({ seasonXP: 100 });
    expect(get().claimBattlePassReward(5, false, 700)).toBe(false); // tier not reached
    expect(get().claimBattlePassReward(2, false, 100)).toBe(true);  // exactly reached
    expect(get().claimBattlePassReward(2, true, 100)).toBe(false);  // no premium pass
  });
});

describe('addXP — leveling and monotonic seasonXP', () => {
  it('levels up, carries remainder, and grows seasonXP by the full amount', () => {
    useGameStore.setState({ xp: 0, level: 1, seasonXP: 0, coins: 0 });
    get().addXP(250); // level 1 needs 100, level 2 needs 150 -> reaches level 3, 0 remainder
    expect(get().level).toBe(3);
    expect(get().seasonXP).toBe(250);
    // Each level-up pays a 100*newLevel coin bonus: +200 reaching L2, +300
    // reaching L3 = 500. This was previously unasserted, so a regression in the
    // bonus formula would pass silently.
    expect(get().coins).toBe(500);
  });

  it('seasonXP never decreases across multiple level-ups', () => {
    useGameStore.setState({ xp: 0, level: 1, seasonXP: 0 });
    get().addXP(100);
    const afterFirst = get().seasonXP;
    get().addXP(500);
    expect(get().seasonXP).toBe(afterFirst + 500);
  });
});

// Level-ups used to be silent: addXP paid the coin bonus and returned nothing,
// so neither the game-over panel nor anything else could say it happened.
describe('addXP reports what changed, and announces level-ups', () => {
  it('returns the level, the bar and the bonus either side of the XP', () => {
    get().syncSeason();
    useGameStore.setState({ xp: 60, level: 1, seasonXP: 60 });
    const p = get().addXP(50); // 110 of 100: level 2, 10 into its 150
    expect(p).toMatchObject({
      levelBefore: 1, xpBefore: 60, xpNeededBefore: 100,
      levelAfter: 2, xpAfter: 10, xpNeededAfter: 150,
      levelsGained: 1, bonusCoins: 200,
      seasonXPBefore: 60, seasonXPAfter: 110,
    });
    // The report is the store's own state, not a separate calculation.
    expect(get().level).toBe(p.levelAfter);
    expect(get().xp).toBe(p.xpAfter);
  });

  it('queues one announcement per call that levels up, and none otherwise', () => {
    useGameStore.setState({ xp: 0, level: 1, coins: 0 });
    const quiet = get().addXP(20);
    expect(quiet.levelsGained).toBe(0);
    expect(quiet.levelUpId).toBeNull();
    expect(get().pendingLevelUps).toEqual([]);

    const big = get().addXP(230); // 250 in all: level 3 (+200 +300)
    expect(get().pendingLevelUps).toEqual([
      { id: big.levelUpId, level: 3, levelsGained: 2, bonusCoins: 500 },
    ]);
  });

  it('dismissLevelUp takes exactly that announcement off the queue', () => {
    useGameStore.setState({ xp: 0, level: 1 });
    const first = get().addXP(100);
    const second = get().addXP(150);
    get().dismissLevelUp(first.levelUpId);
    expect(get().pendingLevelUps.map((l) => l.id)).toEqual([second.levelUpId]);
    get().dismissLevelUp(null); // nothing to dismiss: a no-op, not a crash
    expect(get().pendingLevelUps).toHaveLength(1);
  });

  it('never persists the queue', () => {
    useGameStore.setState({ xp: 0, level: 1 });
    get().addXP(100);
    expect(get().pendingLevelUps).toHaveLength(1);
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    expect(saved.state.level).toBe(2);
    expect(saved.state).not.toHaveProperty('pendingLevelUps');
  });

  it('tracks one level_up per level reached, and nothing for plain XP', async () => {
    const analytics = (await import('@/utils/analytics')).default;
    const spy = vi.spyOn(analytics, 'trackLevelUp');
    try {
      useGameStore.setState({ xp: 0, level: 1 });
      get().addXP(20);
      expect(spy).not.toHaveBeenCalled();
      get().addXP(230); // level 1 -> 3
      expect(spy.mock.calls).toEqual([[2], [3]]);
    } finally {
      spy.mockRestore();
    }
  });

  it('recordBattleResult hands the report through for the game-over panel', () => {
    useGameStore.setState({ xp: 95, level: 1 });
    const res = get().recordBattleResult(false, 0, 0, 0, 1);
    expect(res.xpGain).toBe(20);
    expect(res.progress).toMatchObject({ levelBefore: 1, levelAfter: 2, xpBefore: 95, xpAfter: 15, bonusCoins: 200 });
  });

  it('resetProgress and an account switch clear the queue', () => {
    useGameStore.setState({ xp: 0, level: 1, ownerUserId: 'a' });
    get().addXP(100);
    get().resetProgress();
    expect(get().pendingLevelUps).toEqual([]);
    get().addXP(100);
    get().bindToUser('b');
    expect(get().pendingLevelUps).toEqual([]);
  });
});

describe('recordBattleResult', () => {
  it('on a win pays exactly 25 + streak*5 coins', () => {
    // Assert the EXACT battle payout, not just "> 0". The old >= assertion
    // survived deleting `if (won) addCoins(coinsThisBattle)` entirely, because
    // the flawless-win achievement (finalHP 30, no damage) adds 1000 coins and
    // masked the missing battle reward. So: take a NON-flawless result (finalHP
    // 20, 10 damage taken -> no perfect_win, no comeback) and pre-complete the
    // win/battle-count achievements so nothing else moves the balance.
    useGameStore.setState({
      totalWins: 100, totalBattles: 200, currentWinStreak: 0, coins: 0,
      completedAchievements: ['first_win', 'win_10', 'win_50', 'win_100', 'win_streak_5', 'play_100'],
      dailyStatsDate: new Date().toDateString(), weeklyStatsDate: 'x',
    });
    const before = get().coins;
    const res = get().recordBattleResult(true, 10, 0, 20, 3, 10);

    expect(get().totalWins).toBe(101);
    expect(get().currentWinStreak).toBe(1);
    expect(res.coinsGain).toBe(30);              // 25 + newStreak(1)*5
    expect(get().coins - before).toBe(30);       // nothing else touched the balance
  });

  // Claims against reality: the result panel's streak line quotes
  // battleCoins for the next fight, so the store must pay exactly that when
  // nothing scales it (no Coin Doubler running, no night armed).
  it.each([0, 1, 4])('pays battleCoins for a win on a streak of %i, and for a loss', (streak) => {
    useGameStore.setState({ currentWinStreak: streak, coinDoublerExpiresAt: null, eventArmed: null });
    expect(get().recordBattleResult(true, 10, 0, 20, 3, 10).coinsGain).toBe(battleCoins(true, streak + 1));
    useGameStore.setState({ currentWinStreak: streak, coinDoublerExpiresAt: null, eventArmed: null });
    expect(get().recordBattleResult(false, 0, 0, 0, 1).coinsGain).toBe(battleCoins(false, 0));
  });

  it('on a loss resets the win streak and still grants consolation coins', () => {
    useGameStore.setState({ currentWinStreak: 4, totalLosses: 0, coins: 0 });
    get().recordBattleResult(false, 0, 0, 0, 1);
    expect(get().currentWinStreak).toBe(0);
    expect(get().totalLosses).toBe(1);
    expect(get().coins).toBeGreaterThan(0);
  });

  it('rolls daily/weekly stats over when the date changes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    get().recordBattleResult(true, 5, 0, 30, 1);
    expect(get().todayBattles).toBe(1);

    // Next day — the daily counter resets before counting this battle.
    vi.setSystemTime(new Date('2026-06-02T12:00:00Z'));
    get().recordBattleResult(false, 0, 0, 0, 0);
    expect(get().todayBattles).toBe(1);
  });
});

describe('weekly challenge stats are week-scoped (not lifetime)', () => {
  it('weekBestStreak reflects only this week and a fresh account starts at 0', () => {
    // A veteran with a big all-time streak but no wins this week.
    useGameStore.setState({ bestWinStreak: 9, currentWinStreak: 0, weekBestStreak: 0 });
    expect(get().weekBestStreak).toBe(0); // weekly challenge would NOT be pre-complete
    get().recordBattleResult(true, 0, 0, 30, 1);
    expect(get().weekBestStreak).toBe(1);
  });

  it('does not fold a streak carried from a prior week into weekBestStreak', () => {
    // The exploit: weekBestStreak was Math.max(prev, currentWinStreak+1), and
    // currentWinStreak is the ALL-TIME cross-week streak. A player entering a new
    // week mid-streak would satisfy the w4/w5 streak challenges (targets 3/5)
    // after a single win, re-claiming their pack rewards weekly for one game.
    useGameStore.setState({
      currentWinStreak: 6,        // long streak carried from last week
      weekStreak: 0, weekBestStreak: 0,
      weeklyStatsDate: 'prior-week', // != this week's key -> weeklyReset fires
    });
    get().recordBattleResult(true, 0, 0, 30, 1); // one win this week
    expect(get().currentWinStreak).toBe(7); // all-time streak still advances
    expect(get().weekBestStreak).toBe(1);   // but the WEEKLY best is 1, not 7
  });

  // The test above seeds weekStreak/weekBestStreak at 0 BEFORE the rollover, so
  // it passes whether or not the rollover actually zeroes them — which left the
  // `weeklyReset ? 0 :` guards on both values completely uncovered. Deleting
  // them kept all 361 tests green, and an audit probe did exactly that; the
  // deletion was then swept into a docs commit and shipped to main. This is the
  // case that was missing: last week's values are non-zero going in.
  it('drops LAST week\'s streak values at the rollover, not just a zeroed pair', () => {
    useGameStore.setState({
      weekStreak: 6,          // still running from last week
      weekBestStreak: 6,      // and last week's best
      weeklyStatsDate: 'prior-week',
    });
    get().recordBattleResult(true, 0, 0, 30, 1); // first win of the NEW week

    // Both must restart from this week's single win. Carrying 6 across the
    // Monday boundary completes w4 (3-streak, 2 packs) and w5 (5-streak, 3
    // packs) off one game, every week, forever.
    expect(get().weekStreak).toBe(1);
    expect(get().weekBestStreak).toBe(1);
  });

  it('resets the weekly streak on a loss but keeps the weekly best', () => {
    useGameStore.setState({ weekStreak: 0, weekBestStreak: 0, weeklyStatsDate: 'prior-week' });
    get().recordBattleResult(true, 0, 0, 30, 1);
    get().recordBattleResult(true, 0, 0, 30, 1);
    expect(get().weekStreak).toBe(2);
    expect(get().weekBestStreak).toBe(2);
    get().recordBattleResult(false, 0, 0, 0, 1); // a loss
    expect(get().weekStreak).toBe(0);            // running streak resets
    expect(get().weekBestStreak).toBe(2);        // but the best this week stands
  });

  it('weekNewCards counts only cards added this week, not the whole collection', () => {
    useGameStore.setState({ ownedCards: [1, 2, 3, 4, 5], weekNewCards: 0 });
    expect(get().weekNewCards).toBe(0);
    get().addCards([6, 7]); // two new
    expect(get().weekNewCards).toBe(2);
    get().addCards([6]); // duplicate — not counted
    expect(get().weekNewCards).toBe(2);
  });

  // "Add N new cards" is a weekly quest, and a pack is how cards arrive. No
  // pack had ever counted: the table that settles a pull wrote the kept cards
  // into the set the new ones were then told apart by.
  it('weekNewCards counts what a pack rolled here adds, and calls it new', () => {
    useGameStore.setState({ ownedCards: [], weekNewCards: 0, cardPacks: 1, earnedOpensToday: 0, earnedOpensDay: null });
    const { cards } = get().openCardPack('regular', () => 0.5);
    const added = get().ownedCards.length;
    expect(added).toBeGreaterThan(0);
    expect(cards.filter((card) => card.isNew)).toHaveLength(added);
    expect(get().weekNewCards).toBe(added);
  });

  it('weekNewCards counts what a pack the server rolled adds, and not its repeats', () => {
    useGameStore.setState({ ownedCards: [1, 2], weekNewCards: 0, cardPacks: 1, earnedOpensToday: 0, earnedOpensDay: null });
    const { cards } = get().applyServerPack('regular', { card_ids: ['1', '7', '8'], kept_ids: ['7', '8'], coins: 5, pity: 0 });
    expect(cards.map((card) => card.isNew)).toEqual([false, true, true]);
    expect(get().weekNewCards).toBe(2);
  });

  // The count is this week's: a pack opened first thing on a Monday must not
  // land on last week's total and go with it.
  it('starts a new week before it counts a pack', () => {
    for (const open of [
      () => get().openCardPack('regular', () => 0.5),
      () => get().applyServerPack('regular', { card_ids: ['7'], kept_ids: ['7'], coins: 0, pity: 0 }),
    ]) {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-03T12:00:00Z'));
      useGameStore.setState({ ownedCards: [], weekNewCards: 0, cardPacks: 1, earnedOpensToday: 0, earnedOpensDay: null, weeklyStatsDate: null });
      get().addCards([1, 2, 3]);
      vi.setSystemTime(new Date('2026-06-10T12:00:00Z'));
      const before = get().ownedCards.length;
      open();
      const added = get().ownedCards.length - before;
      expect(added).toBeGreaterThan(0);
      expect(get().weekNewCards).toBe(added);
      get().syncPeriods();
      expect(get().weekNewCards).toBe(added);
    }
  });

  it('weekly stats reset on weekly rollover via syncPeriods', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z')); // a Monday-anchored week
    get().recordBattleResult(true, 0, 0, 30, 1);
    get().addCards([6]);
    expect(get().weekBestStreak).toBeGreaterThan(0);
    // Jump two weeks ahead and sync.
    vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
    get().syncPeriods();
    expect(get().weekBestStreak).toBe(0);
    expect(get().weekNewCards).toBe(0);
  });
});

describe('syncPeriods clears stale stats and claims on rollover', () => {
  it('resets daily stats and daily claims when the day changes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    get().recordBattleResult(true, 5, 0, 30, 2); // sets dailyStatsDate to today
    get().claimChallenge('d1');
    get().claimChallenge('w1');
    expect(get().todayWins).toBe(1);

    vi.setSystemTime(new Date('2026-06-02T12:00:00Z'));
    get().syncPeriods();
    expect(get().todayWins).toBe(0);
    expect(get().claimedChallenges).not.toContain('d1'); // daily cleared
    expect(get().claimedChallenges).toContain('w1');      // weekly kept (same week)
  });

  it('is a no-op within the same day', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    get().recordBattleResult(true, 5, 0, 30, 2);
    get().claimChallenge('d1');
    get().syncPeriods();
    expect(get().todayWins).toBe(1);
    expect(get().claimedChallenges).toContain('d1');
  });
});

describe('checkDailyLogin', () => {
  it('grants the day-1 reward once and is idempotent for the same day', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T08:00:00Z'));
    useGameStore.setState({ coins: 0, lastLoginDate: null, consecutiveLogins: 0 });
    const r1 = get().checkDailyLogin();
    expect(r1).not.toBeNull();
    expect(get().consecutiveLogins).toBe(1);
    const coinsAfterFirst = get().coins;
    // Same day again — no second grant.
    expect(get().checkDailyLogin()).toBeNull();
    expect(get().coins).toBe(coinsAfterFirst);
  });

  it('compensates promised cards with coins when the collection is complete', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-02T08:00:00Z'));
    // Logged in yesterday so today is day 2 (which grants 1 card). Own
    // everything so that card reward has no unowned pool to draw from.
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    useGameStore.setState({
      ownedCards: ALL_CARDS.map(c => c.id),
      completedAchievements: FULL_BINDER_PAID,
      coins: 0,
      lastLoginDate: yesterday.toDateString(),
      consecutiveLogins: 1, // -> newConsecutive 2 -> day index 1 (day 2)
    });
    get().checkDailyLogin();
    // Day-2 reward is 75 coins + 1 card; the card converts to 50 coins.
    expect(get().consecutiveLogins).toBe(2);
    expect(get().coins).toBe(75 + 50);
  });

  it('reports the cards it actually granted, not the ones it promised', () => {
    // The claim panel renders whatever this returns. Card rewards can only draw
    // from cards the player doesn't own, and any shortfall is paid as coins —
    // so a complete collection used to see "+2 cards" for a grant of zero.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-04T08:00:00Z'));
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    useGameStore.setState({
      ownedCards: ALL_CARDS.map((c) => c.id), // nothing left to draw
      completedAchievements: FULL_BINDER_PAID,
      coins: 0,
      lastLoginDate: yesterday.toDateString(),
      consecutiveLogins: 1, // -> day 2, which promises 1 card
    });

    const reward = get().checkDailyLogin();
    expect(reward.day).toBe(2);
    expect(reward.cards).toBe(0);            // truthful: none were granted
    expect(reward.substitutedCards).toBe(1); // and it says what was swapped
    // The coins it reports include the substitution, matching the real balance.
    expect(reward.coins).toBe(get().coins);
  });

  it('grants the gem and pack rewards on a day that awards them (day 7)', () => {
    // The two tests above only cover coin/card grants, so a regression that
    // dropped the gem or pack credit would pass. Streak of 6 -> today is day 7,
    // which awards 300 coins + 25 gems + 2 packs.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-07T08:00:00Z'));
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    useGameStore.setState({
      coins: 0, gems: 0, cardPacks: 0,
      lastLoginDate: yesterday.toDateString(),
      consecutiveLogins: 6, // -> newConsecutive 7 -> day 7
    });
    const reward = get().checkDailyLogin();
    expect(reward.day).toBe(7);
    expect(get().consecutiveLogins).toBe(7);
    // The gem and pack grants are the point of this test — nothing else touches
    // them, so these are exact.
    expect(get().gems).toBe(25);
    expect(get().cardPacks).toBe(2);
    // Coins get the 300 day-7 reward plus the 'daily_7' achievement bonus that a
    // 7-day streak also unlocks, so assert the reward landed as a lower bound.
    expect(get().coins).toBeGreaterThanOrEqual(300);
  });

  it('says which cards it granted, so the panel can show them', () => {
    // It returned a count only, so Daily Rewards drew "+1" for a rare and
    // never said which card had joined the collection.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-04T08:00:00Z'));
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const owned = ALL_CARDS.slice(0, 10).map((c) => c.id);
    useGameStore.setState({
      ownedCards: owned,
      lastLoginDate: yesterday.toDateString(),
      consecutiveLogins: 5, // -> day 6, which grants 3 cards
    });
    const reward = get().checkDailyLogin();
    expect(reward.day).toBe(6);
    expect(reward.cardIds).toHaveLength(DAILY_REWARDS[5].cards);
    expect(reward.cardIds).toHaveLength(reward.cards);
    for (const id of reward.cardIds) {
      expect(owned).not.toContain(id); // new to the player
      expect(get().ownedCards).toContain(id); // and now theirs
    }
  });

  it('names no cards on a day that grants none, or when none are left to draw', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-04T08:00:00Z'));
    useGameStore.setState({ lastLoginDate: null, consecutiveLogins: 0 });
    expect(get().checkDailyLogin().cardIds).toEqual([]); // day 1: coins only

    vi.setSystemTime(new Date('2026-06-05T08:00:00Z'));
    useGameStore.setState({ ownedCards: ALL_CARDS.map((c) => c.id) });
    const full = get().checkDailyLogin(); // day 2 promises a card
    expect(full.day).toBe(2);
    expect(full.cardIds).toEqual([]);
  });
});

describe('dailyClaimDay', () => {
  // Daily Rewards lights "Today" from this before the tap, and checkDailyLogin
  // pays from it on the tap: each case is checked against the real claim.
  const claimDayMatches = (state, now) => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const predicted = dailyClaimDay(state, now);
    useGameStore.setState(state);
    const reward = get().checkDailyLogin();
    expect(reward.day).toBe(predicted.day);
    expect(get().consecutiveLogins).toBe(predicted.streak);
    return predicted;
  };

  it('starts at day 1 for a first claim or a lapsed streak', () => {
    expect(claimDayMatches({ lastLoginDate: null, consecutiveLogins: 0 }, new Date(2026, 5, 10, 9)).day).toBe(1);
    expect(claimDayMatches({ lastLoginDate: new Date(2026, 5, 7).toDateString(), consecutiveLogins: 4 }, new Date(2026, 5, 10, 9)).day).toBe(1);
  });

  it('carries a streak from yesterday, and wraps after day 7', () => {
    expect(claimDayMatches({ lastLoginDate: new Date(2026, 5, 9).toDateString(), consecutiveLogins: 2 }, new Date(2026, 5, 10, 9)).day).toBe(3);
    expect(claimDayMatches({ lastLoginDate: new Date(2026, 5, 9).toDateString(), consecutiveLogins: 7 }, new Date(2026, 5, 10, 9))).toEqual({ day: 1, streak: 8 });
  });
});

// The seven-day table is declared once, in src/lib/dailyRewardTable.js, and the
// store re-exports that very array (pvpOwnership.test.js pins it). The server's
// ownership check reads the same rows to count the cards a run of claims can
// have paid, so a claim that changed one would retune the allowance with it.
describe('DAILY_REWARDS is read, never written, by the claims that pay from it', () => {
  it('is left as it was by the claims: every day of the cycle, a shielded night, a long bender and a comeback', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.25);
    vi.useFakeTimers();
    const before = JSON.stringify(DAILY_REWARDS);
    const rows = [...DAILY_REWARDS];
    // Seven nights in a row (day 7 banks a shield), one night missed and
    // covered by it, six more into the second week, four away, three back.
    const nights = [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 18, 19, 20];
    const claimAll = (ownedCards) => {
      useGameStore.setState({ ownedCards, lastLoginDate: null, consecutiveLogins: 0, streakShields: 0 });
      return nights.map((night) => {
        const now = new Date(2026, 5, 1 + night, 12);
        vi.setSystemTime(now);
        const predicted = dailyClaimDay(get(), now);
        const reward = get().checkDailyLogin();
        expect(reward.day).toBe(predicted.day);
        // What the claim hands the panel is a copy of the row, free to be written to.
        expect(DAILY_REWARDS).not.toContain(reward);
        return reward;
      });
    };
    // A collection with cards left to draw, and a complete one, where the
    // card days pay coins instead: the two ways a card day reads its row.
    const drawing = claimAll([...useGameStore.getInitialState().ownedCards]);
    const complete = claimAll(ALL_CARDS.map((card) => card.id));

    // So the runs did reach what reads a row: each day, a shield spent, the
    // second week's bonus on a day's coins, a comeback, a card paid as coins.
    for (const rewards of [drawing, complete]) {
      expect(new Set(rewards.map((r) => r.day))).toEqual(new Set(DAILY_REWARDS.map((r) => r.day)));
      expect(rewards.some((r) => r.usedShield)).toBe(true);
      expect(rewards.some((r) => r.bonusCoins > 0)).toBe(true);
      expect(rewards.some((r) => r.comeback)).toBe(true);
    }
    expect(complete.some((r) => r.substitutedCards > 0)).toBe(true);

    expect(JSON.stringify(DAILY_REWARDS)).toBe(before);
    expect(DAILY_REWARDS).toHaveLength(rows.length);
    DAILY_REWARDS.forEach((row, index) => expect(row, `row ${index + 1}`).toBe(rows[index]));
  });
});

describe('buyShopItem', () => {
  it('rejects purchases the player cannot afford', () => {
    const gemItem = SHOP_ITEMS.find(i => i.currency === 'gems');
    useGameStore.setState({ gems: 0 });
    const res = get().buyShopItem(gemItem.id);
    expect(res.success).toBe(false);
  });

  it('debits the price and grants the item on success', () => {
    const coinPack = SHOP_ITEMS.find(i => i.currency === 'coins' && i.type === 'pack');
    useGameStore.setState({ coins: coinPack.price, cardPacks: 0 });
    const res = get().buyShopItem(coinPack.id);
    expect(res.success).toBe(true);
    expect(get().coins).toBe(0);
    expect(get().cardPacks).toBe(coinPack.quantity);
  });
});

describe('Coin Doubler booster', () => {
  const HOUR = 60 * 60 * 1000;
  const doubler = SHOP_ITEMS.find((i) => i.id === 'coin_doubler');

  it('is a real purchasable item, not a placeholder', () => {
    // It shipped as an advertised card behind a disabled "Coming Soon" button.
    expect(doubler).toBeDefined();
    expect(doubler.currency).toBe('gems');
    expect(doubler.durationHours).toBeGreaterThan(0);
  });

  it('refuses the purchase and changes nothing when gems are short', () => {
    useGameStore.setState({ gems: doubler.price - 1, coinDoublerExpiresAt: null });
    expect(get().buyShopItem('coin_doubler').success).toBe(false);
    expect(get().gems).toBe(doubler.price - 1);
    expect(get().coinDoublerExpiresAt).toBeNull();
    expect(get().isCoinDoublerActive()).toBe(false);
  });

  it('debits gems and opens the window on purchase', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    useGameStore.setState({ gems: 100, coinDoublerExpiresAt: null });

    expect(get().buyShopItem('coin_doubler').success).toBe(true);
    expect(get().gems).toBe(100 - doubler.price);
    expect(get().isCoinDoublerActive()).toBe(true);
    expect(get().coinDoublerExpiresAt).toBe(Date.now() + doubler.durationHours * HOUR);
  });

  it('doubles battle coins while active, and stops when the window lapses', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    // Assert on weekCoinsEarned: it accumulates exactly the battle payout,
    // whereas the raw coins balance also absorbs one-off achievement and
    // level-up bonuses that would mask the multiplier.
    const payoutOf = (opts) => {
      useGameStore.setState({ weekCoinsEarned: 0, currentWinStreak: 0, weeklyStatsDate: 'x', ...opts });
      get().recordBattleResult(true, 0, 0, 30, 1);
      return get().weekCoinsEarned;
    };

    // Base rate for a first win: 25 + streak(1)*5 = 30.
    expect(payoutOf({ coinDoublerExpiresAt: null })).toBe(30);
    // Same battle shape with the booster running pays double.
    expect(payoutOf({ coinDoublerExpiresAt: Date.now() + 2 * HOUR })).toBe(60);

    // Past the expiry it is inert again — no timer, purely timestamp-driven.
    const expiry = Date.now() + 2 * HOUR;
    vi.setSystemTime(new Date('2026-06-02T12:00:00Z'));
    expect(payoutOf({ coinDoublerExpiresAt: expiry })).toBe(30);
    expect(get().isCoinDoublerActive()).toBe(false);
  });

  it('keeps the weekly coin total equal to what was actually granted', () => {
    // weekCoinsEarned drives a weekly challenge, so it must track the real
    // payout. A hardcoded consolation grant used to sit beside the tracked
    // figure and would drift the moment any multiplier applied.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-03T12:00:00Z'));
    useGameStore.setState({
      coins: 0, weekCoinsEarned: 0, weeklyStatsDate: 'prior-week',
      coinDoublerExpiresAt: Date.now() + HOUR,
    });
    get().recordBattleResult(false, 0, 0, 0, 1); // a LOSS: consolation payout
    expect(get().coins).toBe(get().weekCoinsEarned);
    expect(get().coins).toBe(10); // 5 consolation, doubled
  });

  it('extends an already-running booster instead of truncating it', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    useGameStore.setState({ gems: 500, coinDoublerExpiresAt: null });
    get().buyShopItem('coin_doubler');
    const afterFirst = get().coinDoublerExpiresAt;

    // Buying again a hour later must ADD a full window to the remaining time,
    // not restart from now (which would burn the hours already paid for).
    vi.setSystemTime(new Date('2026-06-01T13:00:00Z'));
    get().buyShopItem('coin_doubler');
    expect(get().coinDoublerExpiresAt).toBe(afterFirst + doubler.durationHours * HOUR);
    expect(get().coinDoublerHoursLeft()).toBe(2 * doubler.durationHours - 1);
  });
});

describe('persist migrate (returning-player safety)', () => {
  async function rehydrateWith(persistedState, version = 2) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: persistedState, version }));
    await useGameStore.persist.rehydrate();
  }

  it('repairs a missing claimedBattlePassRewards shape so claims do not crash', async () => {
    await rehydrateWith({ coins: 500, claimedBattlePassRewards: {} });
    const s = get();
    expect(s.claimedBattlePassRewards.free).toEqual([]);
    expect(s.claimedBattlePassRewards.premium).toEqual([]);
    // The claim path reads .premium.includes — must not throw.
    expect(() => get().claimBattlePassReward(1, true)).not.toThrow();
  });

  it('seeds seasonXP from cumulative level progress for pre-v3 players', async () => {
    await rehydrateWith({ level: 3, xp: 0, coins: 500 });
    // level 1 needs 100, level 2 needs 150 -> seasonXP seeded to 250
    expect(get().seasonXP).toBe(250);
  });

  it('drops the unused music flag and does not reteach a veteran the first fight', async () => {
    await rehydrateWith({ musicEnabled: false, coins: 420, totalBattles: 3 }, 3);
    expect(get().musicEnabled).toBeUndefined();
    expect(get().coins).toBe(420);
    expect(get().firstFightSeen).toBe(true);
    expect(normalizeSave({}).firstFightSeen).toBe(false);
    expect(normalizeSave({ firstFightSeen: false, totalBattles: 9 }).firstFightSeen).toBe(false);
  });

  it('replayFirstFight clears the lesson and arms the next fight without saving that arm', () => {
    useGameStore.setState({ firstFightSeen: true, difficulty: 'hard' });
    get().replayFirstFight();
    expect(get().firstFightSeen).toBe(false);
    expect(get().coachNextFight).toBe(true);
    expect(get().difficulty).toBe('hard');
  });

  it('coerces corrupt numeric fields back to their concrete defaults', async () => {
    // A string ('lots') and a real NaN — both must land on the initialState
    // default, not merely "some number". The old assertions only checked the
    // type, so a coercion that produced NaN or left the string would have passed
    // (NaN is typeof 'number'); this pins the actual repaired values.
    await rehydrateWith({ coins: 'lots', gems: NaN, xp: 'x', level: NaN });
    expect(get().coins).toBe(500);   // initialState.coins
    expect(get().gems).toBe(10);     // initialState.gems
    expect(Number.isNaN(get().gems)).toBe(false);
    expect(get().level).toBe(1);     // initialState.level — NaN must not survive
    expect(Number.isNaN(get().xp)).toBe(false);
  });

  it('defaults missing array fields without throwing', async () => {
    await rehydrateWith({ coins: 500, ownedCards: undefined, claimedChallenges: undefined });
    expect(Array.isArray(get().ownedCards)).toBe(true);
    expect(get().ownedCards.length).toBeGreaterThan(0);
    expect(Array.isArray(get().claimedChallenges)).toBe(true);
  });
});

describe('resetProgress keeps the server-gem high-water mark', () => {
  // The exploit this closes: resetProgress used to restore the whole
  // initialState, including lastSyncedServerGems: 0. The mark records how much
  // purchased currency has already been credited locally, so zeroing it made
  // the next login's reconcileServerGems see the player's entire purchase
  // history as a fresh positive delta and credit it again. Reset, relog,
  // collect — repeatable, so a single real purchase mints gems forever.
  it('does not re-credit a purchase history that was already granted', () => {
    // Player buys 500 gems: the webhook credits the server, the client syncs.
    get().reconcileServerGems(500);
    expect(get().gems).toBe(510); // 10 starting + 500 purchased
    expect(get().lastSyncedServerGems).toBe(500);

    // They spend the lot, then wipe their progress.
    get().spendGems(510);
    expect(get().gems).toBe(0);
    get().resetProgress();

    // Next login re-reads the same authoritative server total. The server has
    // not sold them anything new, so nothing may be credited.
    const afterReset = get().gems;
    get().reconcileServerGems(500);
    expect(get().gems).toBe(afterReset);
    expect(get().lastSyncedServerGems).toBe(500);
  });

  it('still credits a genuine purchase made after a reset', () => {
    get().reconcileServerGems(500);
    get().resetProgress();
    const afterReset = get().gems;

    // A real second purchase raises the server total to 800.
    get().reconcileServerGems(800);
    expect(get().gems).toBe(afterReset + 300); // only the new 300, not all 800
  });

  it('resets everything else it is supposed to', () => {
    useGameStore.setState({ coins: 99999, totalWins: 42, level: 7 });
    get().resetProgress();
    expect(get().coins).toBe(500);
    expect(get().totalWins).toBe(0);
    expect(get().level).toBe(1);
  });

  it('keeps the save bound to the current account (does not null ownerUserId)', () => {
    // Nulling the owner would leave an "unowned" save carrying this player's
    // high-water mark, which the next different account would ADOPT (keep)
    // rather than wipe.
    const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    useGameStore.setState({ ownerUserId: A });
    get().resetProgress();
    expect(get().ownerUserId).toBe(A);
  });

  it("a different account after a reset wipes the mark, so its first purchase credits in full", () => {
    // The regression: reset nulled ownerUserId while keeping lastSyncedServerGems,
    // so account B adopted A's mark and B's real purchase credited 0.
    const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    get().bindToUser(A);
    get().reconcileServerGems(500); // A's mark is now 500
    get().resetProgress();

    // B signs in on the same device: different owner -> wipe branch -> mark zeroed.
    get().bindToUser(B);
    expect(get().lastSyncedServerGems).toBe(0);
    const before = get().gems;
    get().reconcileServerGems(500); // B's own $9.99 bundle -> server total 500
    expect(get().gems).toBe(before + 500); // credited in full, not swallowed
  });
});

describe('resetProgress keeps what the player paid for', () => {
  // A reset used to spread the whole initial state over the save, so a buyer
  // who reset lost every purchased gem and the Premium Pass for good: the
  // high-water mark above is kept, which means no later login could ever
  // credit those gems back.
  const season = () => getCurrentSeason().key;

  it('keeps purchased gems and this season\'s Premium Pass, and a later login credits nothing twice', () => {
    get().reconcileServerGems(500); // bought 500 gems: 10 starting + 500
    useGameStore.setState({ seasonKey: season(), hasBattlePassPremium: true, coins: 4321, level: 9 });

    get().resetProgress();

    expect(get().gems).toBe(510);
    expect(get().hasBattlePassPremium).toBe(true);
    expect(get().seasonKey).toBe(season());
    // Progress did reset.
    expect(get().coins).toBe(500);
    expect(get().level).toBe(1);

    // The next login reads the same server total: nothing new was bought.
    get().reconcileServerGems(500);
    expect(get().gems).toBe(510);
  });

  it('still takes back a refunded purchase after the reset', () => {
    get().reconcileServerGems(500);
    get().resetProgress();
    get().reconcileServerGems(0); // the 500-gem payment is refunded
    expect(get().gems).toBe(10);
  });

  it('keeps unopened gem packs, a running Coin Doubler and cosmetics; drops an expired doubler', () => {
    const running = Date.now() + 3_600_000;
    useGameStore.setState({ premiumPacks: 2, legendaryPacks: 1, cardPacks: 7, coinDoublerExpiresAt: running, unlockedCosmetics: ['Golden Stitch Border'] });
    get().resetProgress();
    expect(get().premiumPacks).toBe(2);
    expect(get().legendaryPacks).toBe(1);
    expect(get().cardPacks).toBe(1); // coin-bought and free packs are progress
    expect(get().coinDoublerExpiresAt).toBe(running);
    expect(get().unlockedCosmetics).toEqual(['Golden Stitch Border']);

    useGameStore.setState({ coinDoublerExpiresAt: Date.now() - 1 });
    get().resetProgress();
    expect(get().coinDoublerExpiresAt).toBeNull();
  });

  it('never leaves fewer gems than a fresh save starts with', () => {
    useGameStore.setState({ gems: 3 });
    get().resetProgress();
    expect(get().gems).toBe(STARTING_GEMS);
  });

  // Wiped, the debt would turn a reversed payment's spent gems into free
  // ones; and the starting gems are not handed out against it.
  it('keeps gems owed, and hands out no starting gems against them', () => {
    useGameStore.setState({ gems: 0, lastSyncedServerGems: 0 });
    get().reconcileServerGems(500);
    get().spendGems(500);
    get().reconcileServerGems(0);
    get().resetProgress();
    expect([get().gems, get().gemDebt]).toEqual([0, 500]);
    get().reconcileServerGems(500); // a won dispute
    expect([get().gems, get().gemDebt]).toEqual([0, 0]);
  });

  it('does not let a claimed Battle Pass tier pay again once its XP is earned back', () => {
    // Both tracks pay gems, and gems now survive a reset: with the claims
    // wiped, reset-and-replay would pay the same tiers over and over.
    const gemTier = BATTLE_PASS_REWARDS.find((r) => r.premium?.type === 'gems');
    useGameStore.setState({ seasonKey: season(), hasBattlePassPremium: true, seasonXP: gemTier.xpRequired });
    expect(get().claimBattlePassTier(gemTier.tier, 'premium').ok).toBe(true);
    const gems = get().gems;

    get().resetProgress();
    expect(get().seasonXP).toBe(0); // the XP is progress, and goes
    useGameStore.setState({ seasonXP: gemTier.xpRequired }); // earned back
    expect(get().claimBattlePassTier(gemTier.tier, 'premium')).toEqual({ ok: false, reason: 'already-claimed' });
    expect(get().gems).toBe(gems);
  });

  it('does not reopen a challenge already claimed this period', () => {
    const today = new Date().toDateString();
    useGameStore.setState({ dailyStatsDate: today, todayWins: 5 });
    expect(get().claimChallenge('d_win_3')).toBe(true);
    get().resetProgress();
    expect(get().todayWins).toBe(0); // the counter is progress
    expect(get().claimChallenge('d_win_3')).toBe(false);
  });

  it('drops a pass stamped for a season that has already ended', () => {
    useGameStore.setState({ seasonKey: getSeason(1).key, hasBattlePassPremium: true, claimedBattlePassRewards: { free: [1], premium: [1] } });
    // Only meaningful while Season 1 is over, which it is from July 2026.
    expect(getCurrentSeason().key).not.toBe(getSeason(1).key);
    get().resetProgress();
    expect(get().hasBattlePassPremium).toBe(false);
    expect(get().claimedBattlePassRewards).toEqual({ free: [], premium: [] });
  });

  it('keeps the shortcuts that were sold as permanent', () => {
    const sold = { instantOpen: true, decksUnlocked: true, storageUnlocked: true, bonusDeckSlot: true, firstConvenience: true };
    useGameStore.setState({ ...sold, streakShields: 1 });
    get().resetProgress();
    expect(get()).toMatchObject(sold);
    expect(get().streakShields).toBe(0); // it guards a streak that is gone
  });

  // The Shortcuts that stay bought are flags, not counters. A reset that
  // cleared them sold the same thing twice: the account's own record of the
  // purchase (convenience_unlocks) is not touched by a reset, so buying again
  // took the gems here and nothing there.
  it('keeps the Shortcuts bought with gems, and the bonus deck slot with its ledger', () => {
    useGameStore.setState({
      instantOpen: true, decksUnlocked: true, storageUnlocked: true,
      bonusDeckSlot: true, firstConvenience: true,
      streakShields: 1, paidRerollsToday: 2,
    });
    get().resetProgress();
    expect([get().instantOpen, get().decksUnlocked, get().storageUnlocked]).toEqual([true, true, true]);
    expect([get().bonusDeckSlot, get().firstConvenience]).toEqual([true, true]);
    // Used up, not kept: a shield and the day's rerolls go with the rest.
    expect([get().streakShields, get().paidRerollsToday]).toEqual([0, 0]);
  });

  it('does not hand out a Shortcut the save never held', () => {
    get().resetProgress();
    expect([get().instantOpen, get().decksUnlocked, get().storageUnlocked]).toEqual([false, false, false]);
    expect([get().bonusDeckSlot, get().firstConvenience]).toEqual([false, false]);
  });

  it('refuses a kept Shortcut as owned afterwards, and takes no gem for it', () => {
    useGameStore.setState({
      gems: 500, lastSyncedServerGems: 500, instantOpen: true, decksUnlocked: true, storageUnlocked: true,
    });
    get().resetProgress();
    for (const id of ['instant_open', 'deck_slots', 'storage']) {
      expect(get().buyConvenience(id), id).toEqual({ ok: false, reason: 'owned' });
    }
    expect([get().gems, get().pendingGemCharges]).toEqual([500, []]);
  });

  it('is described by the same object it applies', () => {
    // Settings words its confirmation from keptThroughReset, so what it says
    // survives is exactly what does.
    useGameStore.setState({
      gems: 777, premiumPacks: 3, seasonKey: season(), hasBattlePassPremium: true,
      instantOpen: true, storageUnlocked: true, bonusDeckSlot: true, firstConvenience: true,
    });
    const promised = keptThroughReset(get());
    expect([promised.instantOpen, promised.storageUnlocked, promised.bonusDeckSlot, promised.firstConvenience]).toEqual([true, true, true, true]);
    get().resetProgress();
    for (const [key, value] of Object.entries(promised)) expect(get()[key], key).toEqual(value);
  });
});

describe('purchaseBattlePassPremium is atomic', () => {
  // Split as `if (spendGems(price)) setBattlePassPremium(true)` in the
  // component, two clicks landing before React re-renders both read
  // hasBattlePassPremium as false from the same closure while spendGems reads
  // live store state — so a player holding 1000 gems paid 1000 for one pass.
  it('a double-click charges once, not twice', () => {
    useGameStore.setState({ gems: 1000, hasBattlePassPremium: false });

    expect(get().purchaseBattlePassPremium(500)).toBe('purchased');
    expect(get().purchaseBattlePassPremium(500)).toBe('already-owned');

    expect(get().gems).toBe(500); // charged exactly once
    expect(get().hasBattlePassPremium).toBe(true);
  });

  it('refuses and charges nothing when the player cannot afford it', () => {
    useGameStore.setState({ gems: 499, hasBattlePassPremium: false });
    expect(get().purchaseBattlePassPremium(500)).toBe('insufficient-gems');
    expect(get().gems).toBe(499);
    expect(get().hasBattlePassPremium).toBe(false);
  });

  it('debits exactly the price on a successful buy', () => {
    useGameStore.setState({ gems: 500, hasBattlePassPremium: false });
    expect(get().purchaseBattlePassPremium(500)).toBe('purchased');
    expect(get().gems).toBe(0);
  });
});

describe("'Flawless' keys off damage taken, not final HP", () => {
  // The bug: perfect_win fired on `won && finalHP === 30`. Healing is capped at
  // 30, so a player who got hit for 12 and healed back to full finished the
  // battle at 30 and claimed "Win without losing HP".
  it('does not award Flawless for a win that took damage but healed back to full', () => {
    useGameStore.setState({ completedAchievements: [] });
    // won, damageDealt, healingDone, finalHP=30 (healed back), cardsPlayed, damageTaken=12
    get().recordBattleResult(true, 20, 12, 30, 4, 12);
    expect(get().completedAchievements).not.toContain('perfect_win');
  });

  it('awards Flawless for a genuinely untouched win', () => {
    useGameStore.setState({ completedAchievements: [] });
    get().recordBattleResult(true, 30, 0, 30, 4, 0);
    expect(get().completedAchievements).toContain('perfect_win');
  });

  it('never awards Flawless on a loss', () => {
    useGameStore.setState({ completedAchievements: [] });
    get().recordBattleResult(false, 0, 0, 30, 1, 0);
    expect(get().completedAchievements).not.toContain('perfect_win');
  });
});

// The board's "last call" (the house lights come up the first time either side
// is this low), the comeback achievement's rule and the words that advertise
// that rule were three copies of the number 5. They read one constant now, and
// these pin the three together so that they cannot drift apart again. The
// board's own side of it is in src/components/GameBoard/lastCall.test.js.
describe('LAST_CALL_HP is the one number for last call and the comeback', () => {
  it('is 5, the figure the comeback achievement has always advertised', () => {
    // Changing it changes a rule players were promised and when the lights
    // come up: a deliberate edit of this line, never a side effect.
    expect(LAST_CALL_HP).toBe(5);
  });

  it('is the figure the comeback achievement advertises', () => {
    const comeback = ACHIEVEMENTS.find((a) => a.id === 'comeback');
    expect(comeback.description).toBe(`Win with ${LAST_CALL_HP} or less HP`);
  });

  it('is the line recordBattleResult draws for the comeback: at it earns it, one above does not', () => {
    useGameStore.setState({ completedAchievements: [] });
    get().recordBattleResult(true, 10, 0, LAST_CALL_HP + 1, 3, 10);
    expect(get().completedAchievements).not.toContain('comeback');
    get().recordBattleResult(true, 10, 0, LAST_CALL_HP, 3, 10);
    expect(get().completedAchievements).toContain('comeback');
  });

  it('is never a comeback on a loss, however low the finish', () => {
    useGameStore.setState({ completedAchievements: [] });
    get().recordBattleResult(false, 10, 0, 1, 3, 10);
    expect(get().completedAchievements).not.toContain('comeback');
  });
});

describe('bindToUser isolates saves per account on a shared device', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';

  // The store persists to ONE device-wide localStorage key and sign-out clears
  // nothing, so a second account inherited the first player's progress — and
  // their lastSyncedServerGems mark, which silently broke the newcomer's
  // purchases.
  it("a different account does not inherit the previous player's progress", () => {
    get().bindToUser(A);
    useGameStore.setState({ coins: 99999, totalWins: 40, ownedCards: [1, 2, 3, 4, 5] });

    get().bindToUser(B);
    expect(get().coins).toBe(500);      // initialState, not A's hoard
    expect(get().totalWins).toBe(0);
    expect(get().ownerUserId).toBe(B);
  });

  it("a newcomer's purchase credits in full rather than being swallowed by the previous player's high-water mark", () => {
    // Player A buys 500 gems on this device.
    get().bindToUser(A);
    get().reconcileServerGems(500);
    expect(get().lastSyncedServerGems).toBe(500);

    // Player B signs in on the same device and buys 500 gems of their own.
    get().bindToUser(B);
    const before = get().gems;
    get().reconcileServerGems(500);

    // Without the reset, delta would be 500 - 500 = 0: B pays and gets nothing.
    expect(get().gems).toBe(before + 500);
  });

  it('the same account signing back in keeps its progress', () => {
    get().bindToUser(A);
    useGameStore.setState({ coins: 4242, totalWins: 7 });
    get().bindToUser(A);
    expect(get().coins).toBe(4242);
    expect(get().totalWins).toBe(7);
  });

  it('adopts a pre-existing unowned save instead of wiping it', () => {
    // A save from before ownerUserId existed.
    useGameStore.setState({ ownerUserId: null, coins: 8888 });
    get().bindToUser(A);
    expect(get().coins).toBe(8888);
    expect(get().ownerUserId).toBe(A);
  });

  it('signing out (no user id) leaves the save alone', () => {
    get().bindToUser(A);
    useGameStore.setState({ coins: 1234 });
    get().bindToUser(undefined);
    expect(get().coins).toBe(1234);
    expect(get().ownerUserId).toBe(A);
  });
});

describe('premium Battle Pass exclusive tiers grant a real entitlement', () => {
  // The bug: claiming an 'exclusive' tier (border/emote) recorded the tier as
  // claimed and showed a toast but granted NOTHING — a player who paid 500 gems
  // for premium got an empty claim. unlockCosmetic now records it.
  it('unlockCosmetic records a cosmetic and is idempotent', () => {
    useGameStore.setState({ unlockedCosmetics: [] });
    get().unlockCosmetic('Gold Border');
    get().unlockCosmetic('Gold Border'); // repeat click
    get().unlockCosmetic('Teddy Emote');
    expect(get().unlockedCosmetics).toEqual(['Gold Border', 'Teddy Emote']);
  });

  it('ignores an empty name', () => {
    useGameStore.setState({ unlockedCosmetics: [] });
    get().unlockCosmetic('');
    get().unlockCosmetic(undefined);
    expect(get().unlockedCosmetics).toEqual([]);
  });
});

describe('weekNewCards is reset-aware (no permanent "Collect N New Cards")', () => {
  afterEach(() => vi.useRealTimers());

  // The bug: addCards bumped weekNewCards, but a player who only collects cards
  // (never battles) had weeklyStatsDate stuck at null, so syncPeriods
  // early-returned and the counter never reset across real week boundaries —
  // leaving the weekly challenge permanently satisfied and re-claimable.
  it('anchors the week on first addCards and resets the counter across a real week boundary', () => {
    vi.useFakeTimers();
    // A Monday.
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    useGameStore.setState({ ownedCards: [], weekNewCards: 0, weeklyStatsDate: null, claimedChallenges: [] });

    get().addCards([1, 2, 3, 4, 5]);
    expect(get().weekNewCards).toBe(5);
    expect(get().weeklyStatsDate).not.toBeNull(); // anchored, so a rollover can be detected

    // Next week: collecting again must count toward the fresh week, not stack.
    vi.setSystemTime(new Date('2026-06-08T12:00:00Z'));
    get().addCards([6, 7]);
    expect(get().weekNewCards).toBe(2); // reset to 0 on rollover, then +2 — NOT 7
  });

  it('same-week collection keeps accumulating', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    useGameStore.setState({ ownedCards: [], weekNewCards: 0, weeklyStatsDate: null });
    get().addCards([1, 2]);
    vi.setSystemTime(new Date('2026-06-03T12:00:00Z')); // same week
    get().addCards([3, 4]);
    expect(get().weekNewCards).toBe(4);
  });
});

describe('the nightly streak pays', () => {
  // A win reaching a paying night (dailyFight.js's NIGHTLY_MILESTONES) adds
  // ordinary card packs in the same set as the streak. No ledger: each night
  // is booked once, so each paying night is crossed once per run. The nights
  // and the packs are read from the table, which dailyFight.test.js pins, so
  // a retune is made there alone.
  const wonLastNight = (dailyStreak, cardPacks = 1) => useGameStore.setState({
    dailyKey: '2026-11-06', dailyResult: 'win', dailyStreak, dailyBest: dailyStreak, cardPacks,
  });
  // The table's paying nights and the first one past them.
  const payingNights = () => {
    const nights = [];
    let night = 0;
    for (let i = 0; i <= NIGHTLY_MILESTONES.length; i += 1) {
      night = nextNightlyMilestone(night).night;
      nights.push(night);
    }
    return nights;
  };
  const first = NIGHTLY_MILESTONES[0];

  it('pays the first paying night its packs, once', () => {
    wonLastNight(first.night - 1, 1);
    const booked = get().recordDailyResult(true, '2026-11-07');
    expect(booked.paid).toEqual(nightlyMilestone(first.night));
    expect(booked.paid.packs).toBe(first.packs);
    expect(booked).toMatchObject({ dailyKey: '2026-11-07', dailyResult: 'win', dailyStreak: first.night });
    expect(get().dailyStreak).toBe(first.night);
    expect(get().cardPacks).toBe(1 + first.packs);
    // The same night again is already on the books: no second payout.
    expect(get().recordDailyResult(true, '2026-11-07')).toBeNull();
    expect(get().cardPacks).toBe(1 + first.packs);
  });

  it('pays every paying night, in the table and past it', () => {
    const nights = payingNights();
    expect(nights.length).toBeGreaterThan(NIGHTLY_MILESTONES.length);
    for (const night of nights) {
      wonLastNight(night - 1, 0);
      const { paid } = get().recordDailyResult(true, '2026-11-07');
      expect(paid, `night ${night}`).toEqual(nightlyMilestone(night));
      expect(paid.packs, `night ${night}`).toBeGreaterThan(0);
      expect(get().cardPacks, `night ${night}`).toBe(paid.packs);
    }
  });

  it('pays nothing on a night that is not a paying one', () => {
    let night = first.night + 1;
    while (nightlyMilestone(night)) night += 1;
    wonLastNight(night - 1, 1);
    const booked = get().recordDailyResult(true, '2026-11-07');
    expect(booked.dailyStreak).toBe(night);
    expect(booked.paid).toBeNull();
    expect(get().cardPacks).toBe(1);
  });

  it('pays nothing for a loss', () => {
    wonLastNight(first.night - 1, 1);
    const booked = get().recordDailyResult(false, '2026-11-07');
    expect(booked).toMatchObject({ dailyResult: 'loss', dailyStreak: 0, paid: null });
    expect(get().cardPacks).toBe(1);
  });

  it('restarts a streak with a skipped night at 1, and pays nothing', () => {
    wonLastNight(first.night - 1, 1);
    const booked = get().recordDailyResult(true, '2026-11-09');
    expect(booked).toMatchObject({ dailyStreak: 1, paid: null });
    expect(get().cardPacks).toBe(1);
  });

  it('only ever pays regular packs', () => {
    useGameStore.setState({ premiumPacks: 1, legendaryPacks: 1 });
    for (const night of payingNights()) {
      wonLastNight(night - 1, 0);
      get().recordDailyResult(true, '2026-11-07');
      expect(get().premiumPacks).toBe(1);
      expect(get().legendaryPacks).toBe(1);
    }
  });
});
