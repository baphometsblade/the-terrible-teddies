// The server's answer to a gem shortcut, and what it may do to the save. The
// gems left the balance at the press. The answer arrives later: out of order,
// or after a purchase. Real money is counted here, so every order is tried.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/packSync', async (importOriginal) => ({
  ...(await importOriginal()),
  syncConvenience: vi.fn(),
}));
vi.mock('@/lib/coinGrantClient', async (importOriginal) => ({
  ...(await importOriginal()),
  extendCoinDoubler: vi.fn(),
}));

import { syncConvenience } from '@/lib/packSync';
import { extendCoinDoubler } from '@/lib/coinGrantClient';
import { REROLL_GEMS, SHIELD_GEMS, STORAGE_GEMS } from '@/lib/convenience';
import { visibleChallenges } from '@/lib/questReroll';
import { SHOP_ITEMS, scratchGameStore, useGameStore } from './gameStore';

const get = () => useGameStore.getState();
const set = (patch) => useGameStore.setState(patch);
const HOUR = 60 * 60 * 1000;

const books = (s = get()) => ({
  gems: s.gems, gemDebt: s.gemDebt, mark: s.lastSyncedServerGems, pending: s.pendingGemCharges,
});
const receipt = (charged, balance) => ({ ok: true, charged, balance, replay: false });

// Each call to a mocked RPC hands back a promise the test answers when it
// likes, in whatever order it likes.
const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
const heldAnswers = (fn) => {
  const waiting = [];
  vi.mocked(fn).mockReset();
  vi.mocked(fn).mockImplementation(() => new Promise((resolve) => { waiting.push(resolve); }));
  return async (nth, data) => { waiting[nth](data); await flush(); };
};

let answer;
let answerDoubler;
beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  answer = heldAnswers(syncConvenience);
  answerDoubler = heldAnswers(extendCoinDoubler);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const buyShield = () => expect(get().buyConvenience('streak_shield')).toMatchObject({ ok: true });
// A paid reroll is only sold once the day's free one is spent.
const buyReroll = () => {
  const quest = () => visibleChallenges(get(), new Date()).daily[0].id;
  get().rerollQuest('daily', quest());
  expect(get().buyQuestReroll('daily', quest())).toBeTruthy();
};
const walkFor = (hours) => ({
  crawlTimer: true, crawlGateUntil: Date.now() + (hours - 0.5) * HOUR,
});

describe('a receipt says what was taken, not where the books stand', () => {
  it('counts each spend once when the receipts land out of order', async () => {
    set({ gems: 100, lastSyncedServerGems: 100 });
    buyShield();
    buyReroll();
    // The server took 15 (85 left), then 8 (77 left). The first answer is the slow one.
    await answer(1, receipt(REROLL_GEMS, 77));
    await answer(0, receipt(SHIELD_GEMS, 85));
    get().reconcileServerGems(77);
    expect(books()).toEqual({ gems: 77, gemDebt: 0, mark: 77, pending: [] });
  });

  it('credits a purchase once when a receipt from before it lands after it', async () => {
    set({ gems: 100, lastSyncedServerGems: 100 });
    buyShield();
    // Server: 100 - 15 = 85, then 500 bought.
    get().reconcileServerGems(585);
    await answer(0, receipt(SHIELD_GEMS, 85));
    get().reconcileServerGems(585);
    expect(books()).toEqual({ gems: 585, gemDebt: 0, mark: 585, pending: [] });
  });

  it('still credits a purchase that a receipt’s balance already included', async () => {
    set({ gems: 100, lastSyncedServerGems: 100 });
    // 500 bought and fulfilled, not reconciled here yet: the server holds 600.
    buyShield();
    await answer(0, receipt(SHIELD_GEMS, 585));
    get().reconcileServerGems(585);
    expect(books()).toEqual({ gems: 585, gemDebt: 0, mark: 585, pending: [] });
  });

  it('leaves the mark alone when a reconcile has already matched the drop', async () => {
    set({ gems: 100, lastSyncedServerGems: 100 });
    buyShield();
    get().reconcileServerGems(85);
    await answer(0, receipt(SHIELD_GEMS, 85));
    expect(books()).toEqual({ gems: 85, gemDebt: 0, mark: 85, pending: [] });
    get().reconcileServerGems(85);
    expect(books()).toEqual({ gems: 85, gemDebt: 0, mark: 85, pending: [] });
  });

  // The server can only take gems it holds. More than this save was ever
  // credited means some were bought and never reached it. The mark cannot go
  // below zero (the account's save would not keep it), so they land now.
  it('credits what the server took over the mark, and never stores a mark below zero', async () => {
    set({ gems: 70, lastSyncedServerGems: 0 });       // 70 earned, 500 bought and not here yet
    expect(get().buyConvenience('storage')).toMatchObject({ ok: true });
    await answer(0, receipt(STORAGE_GEMS, 440));
    expect(get().lastSyncedServerGems).toBe(0);
    get().reconcileServerGems(440);
    expect(books()).toEqual({ gems: 510, gemDebt: 0, mark: 440, pending: [] });
  });

  it('pays what is owed first with a bought gem a receipt turns up', async () => {
    set({ gems: 60, lastSyncedServerGems: 0 });
    get().buyConvenience('storage');
    set({ gemDebt: 25 });
    await answer(0, receipt(STORAGE_GEMS, 440));
    expect([get().gems, get().gemDebt]).toEqual([35, 0]);
  });

  // A replay was charged at some earlier time, perhaps by another device, and
  // this save cannot tell whether its mark has seen it. The quote waits for
  // the reconcile that sees the drop.
  it('leaves a replayed shortcut pending for the reconcile that sees the drop', async () => {
    set({ gems: 100, lastSyncedServerGems: 100 });
    buyShield();
    await answer(0, { ok: true, charged: 0, balance: 85, replay: true });
    expect(books()).toEqual({ gems: 85, gemDebt: 0, mark: 100, pending: [SHIELD_GEMS] });
    get().reconcileServerGems(85);
    expect(books()).toEqual({ gems: 85, gemDebt: 0, mark: 85, pending: [] });
  });

  it('takes a receipt that names no charge as the quote', async () => {
    set({ gems: 100, lastSyncedServerGems: 100 });
    buyShield();
    await answer(0, { ok: true, balance: 85, replay: false });
    get().reconcileServerGems(85);
    expect(books()).toEqual({ gems: 85, gemDebt: 0, mark: 85, pending: [] });
  });
});

// The walk skip is priced by the hour, and the server reads its own clock.
describe('a shortcut charged other than it was quoted', () => {
  it('never costs the player more than the price they confirmed', async () => {
    set({ gems: 3, lastSyncedServerGems: 500, ...walkFor(3) });
    expect(get().skipCrawlTimer()).toMatchObject({ ok: true, gems: 3 });
    await answer(0, receipt(4, 496));
    expect(books()).toEqual({ gems: 0, gemDebt: 0, mark: 496, pending: [] });
    get().reconcileServerGems(496);
    expect(books()).toEqual({ gems: 0, gemDebt: 0, mark: 496, pending: [] });
  });

  it('gives back what was quoted but not charged', async () => {
    set({ gems: 10, lastSyncedServerGems: 500, ...walkFor(3) });
    get().skipCrawlTimer();
    await answer(0, receipt(2, 498));
    get().reconcileServerGems(498);
    expect(books()).toEqual({ gems: 8, gemDebt: 0, mark: 498, pending: [] });
  });

  // The drop is not one of the pending quotes, so the reconcile takes it for a
  // reversal. The receipt that explains it has to put that right.
  it('comes right when a reconcile saw the odd charge before its receipt', async () => {
    for (const [charged, paid] of [[2, 2], [4, 3]]) {
      set({ gems: 3, gemDebt: 0, lastSyncedServerGems: 500, pendingGemCharges: [], ...walkFor(3) });
      const nth = vi.mocked(syncConvenience).mock.calls.length;
      get().skipCrawlTimer();
      get().reconcileServerGems(500 - charged);
      await answer(nth, receipt(charged, 500 - charged));
      get().reconcileServerGems(500 - charged);
      expect(books(), `charged ${charged}`)
        .toEqual({ gems: 3 - paid, gemDebt: 0, mark: 500 - charged, pending: [] });
    }
  });
});

describe('a shortcut the server refused', () => {
  // Paid with earned gems the server does not hold: the local charge stands,
  // and there is no server charge to wait for.
  it('stops waiting for a charge that never happened, so a chargeback that size still lands', async () => {
    set({ gems: 100, lastSyncedServerGems: 80 });
    get().buyConvenience('storage');
    await answer(0, { ok: false, reason: 'PT403' });
    expect(books()).toEqual({ gems: 40, gemDebt: 0, mark: 80, pending: [] });
    get().reconcileServerGems(20);                                  // a reversal of 60
    expect(books()).toEqual({ gems: 0, gemDebt: 20, mark: 20, pending: [] });
  });

  it('keeps waiting when nobody knows whether it was charged', async () => {
    set({ gems: 100, lastSyncedServerGems: 100 });
    buyShield();
    await answer(0, null);
    expect(get().pendingGemCharges).toEqual([SHIELD_GEMS]);
    get().reconcileServerGems(85);
    expect(books()).toEqual({ gems: 85, gemDebt: 0, mark: 85, pending: [] });
  });
});

describe('the Coin Doubler’s receipt', () => {
  const PRICE = SHOP_ITEMS.find((i) => i.id === 'coin_doubler').price;
  const spanEnding = (ms, balance) => ({ ...receipt(PRICE, balance), ends_at: new Date(ms).toISOString() });
  // The store places this call everywhere but under Vitest.
  beforeEach(() => vi.stubEnv('MODE', 'production'));
  const buy = async () => {
    const sent = vi.mocked(extendCoinDoubler).mock.calls.length;
    expect(get().buyShopItem('coin_doubler').success).toBe(true);
    await vi.waitFor(() => expect(extendCoinDoubler).toHaveBeenCalledTimes(sent + 1));
  };

  it('settles like any other shortcut, and takes the end the server names', async () => {
    set({ gems: 100, lastSyncedServerGems: 100 });
    await buy();
    const ends = Date.now() + 24 * HOUR - 5000;
    await answerDoubler(0, spanEnding(ends, 75));
    expect(books()).toEqual({ gems: 75, gemDebt: 0, mark: 75, pending: [] });
    expect(get().coinDoublerExpiresAt).toBe(ends);
  });

  it('stops waiting on a refusal and keeps waiting when there was no answer', async () => {
    set({ gems: 100, lastSyncedServerGems: 100 });
    await buy();
    await buy();
    await answerDoubler(0, { ok: false, reason: 'gems' });
    expect(get().pendingGemCharges).toEqual([PRICE]);
    await answerDoubler(1, null);
    expect(get().pendingGemCharges).toEqual([PRICE]);
    expect(get().gems).toBe(100 - 2 * PRICE);
  });

  it('keeps both days when the first day’s receipt lands last', async () => {
    set({ gems: 100, lastSyncedServerGems: 100 });
    await buy();
    await buy();
    const day = Date.now() + 24 * HOUR;
    await answerDoubler(1, spanEnding(day + 24 * HOUR, 50));
    await answerDoubler(0, spanEnding(day, 75));
    expect(get().coinDoublerExpiresAt).toBe(day + 24 * HOUR);
    expect(books()).toEqual({ gems: 50, gemDebt: 0, mark: 50, pending: [] });
  });
});

// The same rules against a small server, in every order the events can
// happen. `quote` is what the player confirmed; `charge` is what the server's
// own price would be, when it holds enough gems. A balance is read at one
// moment and reconciled at another, as the network does it.
describe('every order of spends, receipts, purchases and reconciles', () => {
  // The store's own actions over the gem books alone, so that tens of
  // thousands of nights take a second.
  const gemBooks = () => {
    const store = scratchGameStore({});
    const { adoptConvenienceReceipt, reconcileServerGems } = store.getState();
    store.setState({ adoptConvenienceReceipt, reconcileServerGems }, true);
    return store;
  };

  const play = (store, start, plan, order) => {
    store.setState({
      gems: start.gems, gemDebt: 0, lastSyncedServerGems: start.server, pendingGemCharges: [], ownerUserId: 'account-a',
    });
    const held = { balance: start.server };
    let expected = start.gems;
    const answers = [];
    const reads = [];
    const step = plan.map(() => 0);
    const does = (chain) => {
      const at = step[chain];
      step[chain] += 1;
      const { kind, quote, charge, amount } = plan[chain];
      const s = store.getState();
      if (kind === 'buy') {
        held.balance += amount;
        expected += amount;
      } else if (kind === 'reversal') {
        held.balance -= amount;
        expected -= amount;
      } else if (kind === 'sync') {
        if (at === 0) reads[chain] = held.balance;
        else s.reconcileServerGems(reads[chain], 'account-a');
      } else if (at === 0) {
        // What every shortcut writes at the press.
        store.setState({ gems: s.gems - quote, pendingGemCharges: [...s.pendingGemCharges, quote] });
      } else if (at === 1) {
        if (held.balance >= charge) {
          held.balance -= charge;
          expected -= Math.min(quote, charge);
          answers[chain] = receipt(charge, held.balance);
        } else {
          expected -= quote;
          answers[chain] = { ok: false, reason: 'PT403' };
        }
      } else {
        s.adoptConvenienceReceipt(answers[chain], quote, 'account-a');
      }
      if (store.getState().lastSyncedServerGems < 0) throw new Error(`mark below zero: ${order.join(',')}`);
    };
    for (const chain of order) does(chain);
    store.getState().reconcileServerGems(held.balance, 'account-a');
    const got = books(store.getState());
    if (got.gems === expected && got.gemDebt === 0 && got.mark === held.balance && got.pending.length === 0) return null;
    return { order: order.join(','), plan: JSON.stringify(plan), got, want: { gems: expected, mark: held.balance } };
  };

  const LENGTH = { spend: 3, sync: 2, buy: 1, reversal: 1 };
  const spend = (quote, charge = quote) => ({ kind: 'spend', quote, charge });
  const buy = (amount) => ({ kind: 'buy', amount });
  const reversal = (amount) => ({ kind: 'reversal', amount });
  const sync = { kind: 'sync' };

  function* orders(left, so = []) {
    if (left.every((n) => n === 0)) { yield so; return; }
    for (let i = 0; i < left.length; i += 1) {
      if (left[i] === 0) continue;
      const next = left.slice();
      next[i] -= 1;
      yield* orders(next, [...so, i]);
    }
  }

  const holding = { gems: 120, server: 100 };       // 20 earned on top of 100 bought
  const nothingBought = { gems: 150, server: 0 };   // all earned: the server refuses until a purchase lands
  it.each([
    ['two prices', holding, [spend(15), spend(8), buy(500), sync]],
    ['the same price twice', holding, [spend(8), spend(8), buy(500), sync]],
    ['a skip charged under its quote', holding, [spend(3, 2), spend(8), buy(500), sync]],
    ['a skip charged over its quote', holding, [spend(3, 4), spend(15), buy(500), sync]],
    ['a skip quoted at another shortcut’s price', holding, [spend(8, 7), spend(8), buy(500), sync]],
    ['one under and one over', holding, [spend(3, 2), spend(2, 3), buy(500), sync]],
    ['a first purchase the save has not seen', nothingBought, [spend(80), spend(40), buy(500), sync]],
  ])('comes out exact: %s', (_name, start, plan) => {
    const store = gemBooks();
    const wrong = [];
    let tried = 0;
    for (const order of orders(plan.map((c) => LENGTH[c.kind]))) {
      tried += 1;
      const miss = play(store, start, plan, order);
      if (miss) wrong.push(miss);
    }
    expect(tried).toBe(5040);
    expect(wrong.length, JSON.stringify(wrong[0])).toBe(0);
  });

  // Two rerolls out at once, and bought gems for one of them: a reconcile that
  // sees the one drop cannot tell whose it was, and one of the two answers is
  // a refusal. That order is settled for the player, never against them.
  it('never costs the player a gem when one of two like spends was refused', () => {
    const store = gemBooks();
    const plan = [spend(8), spend(8), sync, sync];
    const off = new Set();
    for (const order of orders(plan.map((c) => LENGTH[c.kind]))) {
      const miss = play(store, { gems: 100, server: 8 }, plan, order);
      off.add(miss ? miss.got.gems - miss.got.gemDebt - miss.want.gems : 0);
    }
    expect([...off].sort()).toEqual([0, 8]);
  });

  it('comes out exact over longer nights, a reversed payment among them', () => {
    // mulberry32: the same nights every run.
    let seed = 0x7eddee;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (list) => list[Math.floor(random() * list.length)];
    const shortcuts = [spend(80), spend(40), spend(15), spend(8), spend(8), spend(25), spend(25), spend(3, 2), spend(3, 4), spend(8, 9)];
    const store = gemBooks();
    const wrong = [];
    for (let night = 0; night < 3000; night += 1) {
      const plan = [
        ...Array.from({ length: 4 }, () => pick(shortcuts)),
        buy(pick([50, 150, 500])), buy(500), reversal(pick([50, 150, 500])),
        sync, sync, sync,
      ];
      const order = plan.flatMap((c, i) => Array(LENGTH[c.kind]).fill(i));
      for (let i = order.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const miss = play(store, { gems: 1100, server: 1000 }, plan, order);
      if (miss) wrong.push(miss);
    }
    expect(wrong.length, JSON.stringify(wrong[0])).toBe(0);
  });
});
