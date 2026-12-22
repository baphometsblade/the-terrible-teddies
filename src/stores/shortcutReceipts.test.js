import { beforeEach, describe, expect, it, vi } from 'vitest';

// The server's answer to a shortcut reaches the store through syncConvenience;
// gameStore.test.js hands adoptConvenienceReceipt its answers directly, and
// this file pins the wiring in front of it: that each way of buying asks the
// server (or, for Binder space with the pool short, does not), and that the
// answer it gets is read for the account that made the charge.
vi.mock('@/lib/packSync', async (importOriginal) => ({
  ...(await importOriginal()),
  syncConvenience: vi.fn(() => Promise.resolve(null)),
}));
// The notice a refused Binder space raises is the store's own, so it is seen
// here as the call it makes rather than drawn.
vi.mock('@/components/ui/use-toast', async (importOriginal) => ({
  ...(await importOriginal()),
  toast: vi.fn(),
}));

import { useGameStore, SAVE_FIELDS, BINDER_REFUSED_NOTICE, BINDER_NOT_BOUGHT_NOTICE, boughtGemsShort } from './gameStore';
import { syncConvenience } from '@/lib/packSync';
import { toast } from '@/components/ui/use-toast';
import { cloudPayload } from '@/lib/saveBinding';
import { convenienceById } from '@/lib/convenience';

const get = () => useGameStore.getState();
// The two PT403 refusals buy_convenience raises, as gemCharge.js hands them on.
const OWNED = { ok: false, reason: 'PT403', kind: 'owned' };
const SHORT = { ok: false, reason: 'PT403', kind: 'short' };
// Past every promise the store chains on the answer.
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  localStorage.clear();
  // What the page is waiting on from the server is not part of the store's
  // state, so putting the state back does not forget it; a reset does.
  get().resetProgress();
  useGameStore.setState(useGameStore.getInitialState(), true);
  vi.mocked(syncConvenience).mockReset();
  vi.mocked(syncConvenience).mockImplementation(() => Promise.resolve(null));
  vi.mocked(toast).mockClear();
});

describe('a shortcut and the server\'s answer to it', () => {
  it('hands the quote back when the account already holds the unlock', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 0 });
    vi.mocked(syncConvenience).mockResolvedValueOnce(OWNED);
    expect(get().buyConvenience('deck_slots')).toEqual({ ok: true });
    // Charged at once, as before: the answer is not waited for.
    expect([get().gems, get().decksUnlocked, get().pendingGemCharges]).toEqual([460, true, [40]]);
    await settle();
    expect([get().gems, get().decksUnlocked, get().pendingGemCharges]).toEqual([500, true, []]);
    expect(syncConvenience).toHaveBeenCalledTimes(1);
    expect(vi.mocked(syncConvenience).mock.calls[0][1]).toBe('deck_slots');
  });

  it('keeps the spend when the pool could not pay, and forgets the pending charge', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 0 });
    vi.mocked(syncConvenience).mockResolvedValueOnce(SHORT);
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    await settle();
    expect([get().gems, get().instantOpen, get().pendingGemCharges]).toEqual([420, true, []]);
  });

  it('settles a receipt by what it charged: a purchase that landed in the gap arrives at the reconcile', async () => {
    useGameStore.setState({ gems: 100, gemDebt: 0, lastSyncedServerGems: 100 });
    vi.mocked(syncConvenience).mockResolvedValueOnce({ ok: true, replay: false, charged: 80, balance: 200 });
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    await settle();
    expect([get().gems, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([20, 20, []]);
    get().reconcileServerGems(200);
    expect([get().gems, get().lastSyncedServerGems]).toEqual([200, 200]);
  });

  it('leaves the answer unread when none comes', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 500 });
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    await settle();
    expect([get().gems, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([420, 500, [80]]);
  });

  // A sign-out and a sign-in on a shared device while the request is out: the
  // answer is the first account's pool, and the save in hand is the second's.
  it('drops an answer that arrives after the save has gone to another account', async () => {
    useGameStore.setState({ ownerUserId: 'u-a', gems: 500, gemDebt: 0, lastSyncedServerGems: 500 });
    let answer;
    vi.mocked(syncConvenience).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });

    get().bindToUser('u-b');
    const second = { gems: get().gems, mark: get().lastSyncedServerGems, pending: get().pendingGemCharges };
    expect(get().ownerUserId).toBe('u-b');

    answer({ ok: true, replay: false, charged: 80, balance: 9000 });
    await settle();
    expect({ gems: get().gems, mark: get().lastSyncedServerGems, pending: get().pendingGemCharges }).toEqual(second);
  });

  it('drops a walk skip\'s answer the same way', async () => {
    useGameStore.setState({
      ownerUserId: 'u-a', gems: 50, gemDebt: 0, lastSyncedServerGems: 500,
      crawlTimer: true, crawlGateUntil: Date.now() + 2.5 * HOUR,
    });
    let answer;
    vi.mocked(syncConvenience).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    expect(get().skipCrawlTimer()).toMatchObject({ ok: true });

    get().bindToUser('u-b');
    const second = { gems: get().gems, mark: get().lastSyncedServerGems, pending: get().pendingGemCharges };

    answer({ ok: true, replay: false, charged: 1, balance: 9000 });
    await settle();
    expect({ gems: get().gems, mark: get().lastSyncedServerGems, pending: get().pendingGemCharges }).toEqual(second);
  });
});

describe('Binder space with the purchased pool short', () => {
  it('is refused before the server is asked, and before any gem is taken', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 0 });
    expect(get().buyConvenience('storage')).toEqual({ ok: false, reason: 'pool' });
    await settle();
    expect(syncConvenience).not.toHaveBeenCalled();
    expect([get().gems, get().storageUnlocked, get().pendingGemCharges]).toEqual([500, false, []]);
  });

  it('is bought, and the server asked, once the pool covers it', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 60 });
    vi.mocked(syncConvenience).mockResolvedValueOnce({ ok: true, replay: false, charged: 60, balance: 0 });
    expect(get().buyConvenience('storage')).toEqual({ ok: true });
    await settle();
    expect(vi.mocked(syncConvenience).mock.calls[0][1]).toBe('storage');
    expect([get().gems, get().storageUnlocked, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([440, true, 0, []]);
  });
});

// The account's side of buy_convenience (20261205191100_pack_spend_races.sql),
// with its answers held back until the test lets them through, so a test
// decides when each receipt lands and what the page sees before it does. The
// server takes the charges in the order the requests reach it, and its checks
// run in the migration's order: the unlock already held, then the pool.
const PRICES = { instant_open: 80, deck_slots: 40, storage: 60, streak_shield: 15, crawl_skip: 3 };
const account = ({ pool, owns = [] }) => {
  const held = [];
  const server = {
    pool,
    owns: new Set(owns),
    asked: [],
    answer(sku) {
      server.asked.push(sku);
      if (server.owns.has(sku)) return OWNED;
      if (server.pool < PRICES[sku]) return SHORT;
      server.pool -= PRICES[sku];
      if (['instant_open', 'deck_slots', 'storage'].includes(sku)) server.owns.add(sku);
      return { ok: true, replay: false, charged: PRICES[sku], balance: server.pool };
    },
    // Every request held so far reaches the account, and is answered.
    deliver() {
      for (const send of held.splice(0)) send();
    },
  };
  vi.mocked(syncConvenience).mockImplementation((_nonce, sku) => new Promise((resolve) => {
    held.push(() => resolve(server.answer(sku)));
  }));
  return server;
};

const storage = convenienceById('storage');

// Binder space is bought with gems the server will not take: the mark that
// says it can (the pool as this save last read it) is above the pool, because
// a reversal has not been read yet, and the account answers "not enough gems".
// The gems were taken here at once; they come back, and so does the unlock the
// account never recorded, rather than leaving a paid-for flag only this device
// believes in.
describe('Binder space the account refuses after the gems were taken', () => {
  it('hands the gems back, takes the unlock back, and says so once', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 100 });
    const server = account({ pool: 10 });
    expect(get().buyConvenience('storage')).toEqual({ ok: true });
    expect([get().gems, get().storageUnlocked, get().pendingGemCharges]).toEqual([440, true, [60]]);

    server.deliver();
    await settle();
    expect(server.asked).toEqual(['storage']);
    expect(server.owns.has('storage')).toBe(false);
    expect([get().gems, get().gemDebt, get().storageUnlocked, get().pendingGemCharges]).toEqual([500, 0, false, []]);
    // The pool was not touched: nothing was charged there, and what the mark
    // is above is for the next reconcile to read, not for this answer to guess.
    expect(get().lastSyncedServerGems).toBe(100);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith({ queue: true, ...BINDER_REFUSED_NOTICE });
  });

  it('pays what is owed before it hands anything back', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 20, lastSyncedServerGems: 100 });
    const server = account({ pool: 10 });
    expect(get().buyConvenience('storage')).toEqual({ ok: true });
    server.deliver();
    await settle();
    // 60 back: 20 to what was owed, 40 to the balance.
    expect([get().gems, get().gemDebt, get().storageUnlocked]).toEqual([440 + 40, 0, false]);
  });

  it('can be tried again: the same press is bought once the pool covers it', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 100 });
    const server = account({ pool: 10 });
    expect(get().buyConvenience('storage')).toEqual({ ok: true });
    server.deliver();
    await settle();
    expect(get().storageUnlocked).toBe(false);

    server.pool = 100;
    useGameStore.setState({ lastSyncedServerGems: 100 });
    expect(get().buyConvenience('storage')).toEqual({ ok: true });
    server.deliver();
    await settle();
    expect([get().gems, get().storageUnlocked, get().lastSyncedServerGems, get().pendingGemCharges]).toEqual([440, true, 40, []]);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  // Binder space is only what the account records. A call it turned away for
  // any other reason (a limit, a session it no longer takes, a backend without
  // the function) or that was never made recorded nothing either, so the player
  // would be paying for a flag nothing honours. The gems come back, the flag
  // goes, and the line does not blame the pool, which was not the reason.
  it('gives the gems back and takes the unlock back when the call was turned away, with a line that does not blame the pool', async () => {
    for (const refusal of [
      { ok: false, reason: 'PT429' }, { ok: false, reason: 'PGRST301' }, { ok: false, reason: 'not-sent' },
    ]) {
      useGameStore.setState({
        gems: 500, gemDebt: 0, lastSyncedServerGems: 100, storageUnlocked: false, pendingGemCharges: [],
      });
      vi.mocked(toast).mockClear();
      vi.mocked(syncConvenience).mockResolvedValueOnce(refusal);
      expect(get().buyConvenience('storage')).toEqual({ ok: true });
      expect([get().gems, get().storageUnlocked, get().pendingGemCharges]).toEqual([440, true, [60]]);
      await settle();
      expect([get().gems, get().gemDebt, get().storageUnlocked, get().pendingGemCharges], refusal.reason).toEqual([500, 0, false, []]);
      expect(toast).toHaveBeenCalledTimes(1);
      expect(toast).toHaveBeenCalledWith({ queue: true, ...BINDER_NOT_BOUGHT_NOTICE });
    }
  });

  // No answer is not a refusal: nobody knows whether the account recorded the
  // unlock, and the charge waits for the reconcile as it always did.
  it('leaves Binder space and the gems as they are when no answer comes', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 100, storageUnlocked: false, pendingGemCharges: [] });
    vi.mocked(syncConvenience).mockResolvedValueOnce(null);
    expect(get().buyConvenience('storage')).toEqual({ ok: true });
    await settle();
    expect([get().gems, get().storageUnlocked, get().pendingGemCharges]).toEqual([440, true, [60]]);
    expect(toast).not.toHaveBeenCalled();
  });

  // The other shortcuts are effects this device applies by itself, so what
  // was earned still buys them and an account that could not take the gems
  // leaves the effect where it is, as an answer that never comes does.
  it('leaves the other shortcuts as they were: the spend and the effect stand, and nothing is said', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 0 });
    const server = account({ pool: 10 });
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    server.deliver();
    await settle();
    expect([get().gems, get().instantOpen, get().pendingGemCharges]).toEqual([420, true, []]);
    expect(toast).not.toHaveBeenCalled();
  });

  // The answer is the first account's, and the save in hand is the second's.
  it('drops the refusal of another account\'s save: nothing handed back, nothing said', async () => {
    useGameStore.setState({ ownerUserId: 'u-a', gems: 500, gemDebt: 0, lastSyncedServerGems: 100 });
    const server = account({ pool: 10 });
    expect(get().buyConvenience('storage')).toEqual({ ok: true });

    get().bindToUser('u-b');
    const second = { gems: get().gems, flag: get().storageUnlocked, pending: get().pendingGemCharges };
    server.deliver();
    await settle();
    expect({ gems: get().gems, flag: get().storageUnlocked, pending: get().pendingGemCharges }).toEqual(second);
    expect(toast).not.toHaveBeenCalled();
  });
});

// A second shortcut bought before the first one's receipt is applied meets
// the pool as this save last read it, which still has the first charge in it.
// What the page has sent and not had answered is taken off the mark, so that
// Binder space asks for the pool that is left, and is refused here instead of
// at the account.
describe('a shortcut charge the account has not answered yet', () => {
  it('is taken off the pool Binder space is bought from, and the account is asked only for the first', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 100 });
    const server = account({ pool: 100 });
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    expect(boughtGemsShort(get(), storage)).toBe(true);
    expect(get().buyConvenience('storage')).toEqual({ ok: false, reason: 'pool' });
    // Nothing was taken for it, and the first is as it was charged.
    expect([get().gems, get().storageUnlocked, get().pendingGemCharges]).toEqual([420, false, [80]]);

    server.deliver();
    await settle();
    expect(server.asked).toEqual(['instant_open']);
    expect([get().gems, get().instantOpen, get().storageUnlocked, get().lastSyncedServerGems, get().pendingGemCharges])
      .toEqual([420, true, false, 20, []]);
    // Once the receipt has landed the mark says the same, on its own.
    expect(get().buyConvenience('storage')).toEqual({ ok: false, reason: 'pool' });
    expect(toast).not.toHaveBeenCalled();
  });

  it('is let go of when its receipt lands: what the mark then says is all there is', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 180 });
    const server = account({ pool: 180 });
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    expect(boughtGemsShort(get(), storage)).toBe(false);
    expect(get().buyConvenience('storage')).toEqual({ ok: true });
    server.deliver();
    await settle();
    // 180 less 80 left 100, and a held-on-to 80 would have refused 60 of it.
    expect(server.asked).toEqual(['instant_open', 'storage']);
    expect([get().gems, get().instantOpen, get().storageUnlocked, get().lastSyncedServerGems, get().pendingGemCharges])
      .toEqual([360, true, true, 40, []]);
    expect(toast).not.toHaveBeenCalled();
  });

  it('is let go of when the account answers nothing, and when the call fails', async () => {
    for (const outcome of [() => Promise.resolve(null), () => Promise.reject(new Error('offline'))]) {
      useGameStore.setState({
        gems: 500, gemDebt: 0, lastSyncedServerGems: 100, instantOpen: false, pendingGemCharges: [],
      });
      vi.mocked(syncConvenience).mockImplementationOnce(outcome);
      expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
      expect(boughtGemsShort(get(), storage)).toBe(true);
      await settle();
      // No answer: the charge stays pending for a reconcile, and the mark
      // is where it was, so the pool is what the save last read.
      expect(boughtGemsShort(get(), storage)).toBe(false);
      expect(get().pendingGemCharges).toEqual([80]);
    }
  });

  // The receipt is applied in a write, and what reads the pool at it
  // (the shop's tile, drawn on each write) must not count the charge twice: once
  // in the mark the receipt is moving and once in the page's wait. So the wait
  // is over before the receipt is read, not after it. The mark moves by the
  // charge and the wait ends by the same amount, so a pool that covers Binder
  // space before the receipt covers it at the write.
  it('is off the record before the receipt is applied, so no read between its writes counts it twice', async () => {
    // 21 gems were bought in the gap: the pool after the 80 is 91, and the
    // mark moves by the charge alone, to 70 (the 21 arrive at the reconcile).
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 150 });
    const server = account({ pool: 171 });
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    // 150 less the 80 on its way is 70: Binder space (60) is within reach.
    expect(boughtGemsShort(get(), storage)).toBe(false);

    const reads = [];
    const stop = useGameStore.subscribe((state) => { reads.push(boughtGemsShort(state, storage)); });
    server.deliver();
    await settle();
    stop();
    expect(get().lastSyncedServerGems).toBe(70);
    expect(reads.length).toBeGreaterThan(0);
    // Counted twice (the mark already down, the wait not yet over) it would
    // read 150 - 80 - 80 and say short at the write.
    expect(reads).not.toContain(true);
  });

  // The charges the save keeps pending can outlive their receipts (an answer
  // that never came), and a stale one is not a request the account has in
  // hand: counted, it would refuse a Binder space the pool pays for, for as
  // long as the entry stayed.
  it('is not the pending charges: one the save still holds from an answer that never came refuses nothing', async () => {
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 100 });
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    await settle();
    expect(get().pendingGemCharges).toEqual([80]);
    expect(boughtGemsShort(get(), storage)).toBe(false);
    expect(get().buyConvenience('storage')).toEqual({ ok: true });
    expect(get().storageUnlocked).toBe(true);
  });

  it('counts the walk skip\'s charge too: it comes out of the same pool', async () => {
    useGameStore.setState({
      gems: 500, gemDebt: 0, lastSyncedServerGems: 62,
      crawlTimer: true, crawlGateUntil: Date.now() + 2.5 * HOUR,
    });
    const server = account({ pool: 62 });
    expect(boughtGemsShort(get(), storage)).toBe(false);
    expect(get().skipCrawlTimer()).toMatchObject({ ok: true, gems: 3 });
    // 62 less the 3 on its way is 59, a gem short of Binder space.
    expect(boughtGemsShort(get(), storage)).toBe(true);
    server.deliver();
    await settle();
    expect(get().lastSyncedServerGems).toBe(59);
    expect(boughtGemsShort(get(), storage)).toBe(true);
  });

  // The charges the page is waiting on are about the save in hand, so what
  // replaces or ends that save lets go of them: a reset, a sign-out (the
  // store hears it as a bind to no one) and another account's sign-in.
  describe('is let go of by', () => {
    const waiting = () => {
      useGameStore.setState({ ownerUserId: 'u-a', gems: 500, gemDebt: 0, lastSyncedServerGems: 100 });
      account({ pool: 100 });
      expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
      expect(boughtGemsShort(get(), storage)).toBe(true);
    };

    it('a reset of the save', () => {
      waiting();
      get().resetProgress();
      // The reset keeps the mark, and what was charged stays charged: only
      // the page's wait for the account is forgotten.
      expect(get().lastSyncedServerGems).toBe(100);
      expect(boughtGemsShort(get(), storage)).toBe(false);
    });

    it('a sign-out, which leaves the save in place', () => {
      waiting();
      get().bindToUser(undefined);
      expect([get().ownerUserId, get().lastSyncedServerGems]).toEqual(['u-a', 100]);
      expect(boughtGemsShort(get(), storage)).toBe(false);
    });

    it('another account\'s sign-in, which wipes the save', () => {
      waiting();
      get().bindToUser('u-b');
      useGameStore.setState({ lastSyncedServerGems: 100 });
      expect(boughtGemsShort(get(), storage)).toBe(false);
    });
  });

  // It is a fact about this page's requests, and it dies with the page: in
  // no field of the save, so in no copy of it, and nothing for the account.
  it('is not saved: it is no field of the store, of its persisted copy or of the cloud save', () => {
    const fields = Object.keys(get()).filter((key) => typeof get()[key] !== 'function').sort();
    const payload = Object.keys(cloudPayload(get())).sort();
    useGameStore.setState({ gems: 500, gemDebt: 0, lastSyncedServerGems: 100 });
    account({ pool: 100 });
    expect(get().buyConvenience('instant_open')).toEqual({ ok: true });
    expect(boughtGemsShort(get(), storage)).toBe(true);

    expect(Object.keys(get()).filter((key) => typeof get()[key] !== 'function').sort()).toEqual(fields);
    expect(Object.keys(cloudPayload(get())).sort()).toEqual(payload);
    const persisted = JSON.parse(localStorage.getItem('terrible-teddies-storage')).state;
    expect(Object.keys(persisted).every((key) => key in get())).toBe(true);
    expect(JSON.stringify(persisted)).not.toMatch(/in.?flight/i);
    expect(SAVE_FIELDS.some((key) => /in.?flight/i.test(key))).toBe(false);
  });
});
