import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/utils/supabaseClient';
import {
  DEAL_WAIT_MS, FALLBACK_CLOSE_MS, dropLateHouseDeal, flushHouseRewards, issueFallbackHouseTicket,
  requestVerifiedHouseDeal, verifyHouseResult,
} from './houseClient';
import { nightOn, MODIFIERS } from './dailyFight';
import { HOUSE_ENGINES } from './houseEngine';
import { HOUSE_QUEUE_KEY, houseRewardsWaiting, REWARD_RETRY_MS, SEND_FIRST_MS } from './rewardTicket';

vi.mock('@/utils/supabaseClient', () => ({
  supabase: {
    auth: { getSession: vi.fn() },
    functions: { invoke: vi.fn() },
    rpc: vi.fn(),
  },
}));

beforeEach(() => {
  supabase.rpc.mockResolvedValue({ data: { ok: true, coins: 0 }, error: null });
});

afterEach(() => {
  dropLateHouseDeal();
  localStorage.clear();
  vi.clearAllMocks();
});

describe('flushHouseRewards', () => {
  it('sends a queued ticket on pagehide before the retry wait', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't' } } });
    supabase.functions.invoke.mockResolvedValueOnce({ data: { ok: false, reason: 'early' }, error: null });
    await verifyHouseResult('ticket-hide', [{ t: 'concede' }]);
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(1);

    supabase.functions.invoke.mockResolvedValueOnce({ data: { ok: true, replay: true }, error: null });
    window.dispatchEvent(new Event('pagehide'));
    await vi.waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledTimes(2));
    expect(supabase.functions.invoke).toHaveBeenLastCalledWith('verify-house-reward', {
      body: { op: 'verify', ticket_id: 'ticket-hide', actions: [{ t: 'concede' }] },
    });
  });

  it('sends a queued ticket when the tab is hidden', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't' } } });
    supabase.functions.invoke.mockResolvedValueOnce({ data: { ok: false, reason: 'slow' }, error: null });
    await verifyHouseResult('ticket-hidden', [{ t: 'end' }]);
    supabase.functions.invoke.mockResolvedValueOnce({ data: { ok: true, replay: true }, error: null });

    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledTimes(2));
    hidden.mockRestore();
  });

  it('leaves a fresh ticket queued until the retry wait, unless told to flush', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't' } } });
    supabase.functions.invoke.mockResolvedValue({ data: { ok: false, reason: 'early' }, error: null });
    await verifyHouseResult('ticket-wait', [{ t: 'end' }]);
    await flushHouseRewards();
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(1);
    await flushHouseRewards({ force: true });
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(2);
  });
});

// One device, two accounts. Tickets are the account's they were issued to,
// and the server answers "missing" to anyone else's session, which used to
// drop the row: the fight then counted for nobody.
describe('results waiting for more than one account', () => {
  const ACTIONS = [{ t: 'end' }];
  const signIn = (id) => supabase.auth.getSession.mockResolvedValue({
    data: { session: id ? { access_token: `token-${id}`, user: { id } } : null },
  });
  const queued = () => JSON.parse(localStorage.getItem(HOUSE_QUEUE_KEY) || '[]');
  const asked = () => supabase.functions.invoke.mock.calls.map(([, { body }]) => body.ticket_id);
  // The row outlives the receipt by one call, the bonus.
  const settled = () => vi.waitFor(() => expect(localStorage.getItem(HOUSE_QUEUE_KEY)).toBeNull());
  const answer = (data) => supabase.functions.invoke.mockResolvedValue({ data, error: null });
  // A server that pays each ticket to the account it was issued to.
  const tickets = (owners) => {
    supabase.functions.invoke.mockImplementation(async (_fn, { body }) => {
      const { data } = await supabase.auth.getSession();
      const mine = owners[body.ticket_id] === data.session.user.id;
      return { data: mine ? { ok: true, replay: false } : { ok: false, reason: 'missing' }, error: null };
    });
  };

  it('keeps an account\'s result until that account is signed in again', async () => {
    signIn('anna');
    supabase.functions.invoke.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await verifyHouseResult('annas', ACTIONS, 'anna');
    expect(queued()).toMatchObject([{ ticketId: 'annas', owner: 'anna' }]);

    tickets({ annas: 'anna' });
    supabase.functions.invoke.mockClear();
    signIn('bert');
    await flushHouseRewards({ force: true });
    signIn(null);
    await flushHouseRewards({ force: true });
    expect(asked()).toEqual([]);
    expect(queued()).toHaveLength(1);

    signIn('anna');
    await flushHouseRewards({ force: true });
    expect(asked()).toEqual(['annas']);
    // Paid, so nothing is left to send, and nothing says there is.
    await settled();
  });

  // The session can change hands while the fight is being settled.
  it('sends no result under another account\'s session, and keeps it for its own', async () => {
    signIn('bert');
    await expect(verifyHouseResult('annas', ACTIONS, 'anna')).resolves.toBeNull();
    expect(asked()).toEqual([]);
    expect(queued()).toMatchObject([{ ticketId: 'annas', owner: 'anna' }]);
  });

  it('keeps each account its own newest four', async () => {
    signIn('anna');
    answer({ ok: false, reason: 'early' });
    await verifyHouseResult('annas', ACTIONS, 'anna');
    signIn('bert');
    for (const n of [1, 2, 3, 4, 5]) await verifyHouseResult(`berts-${n}`, ACTIONS, 'bert');
    expect(queued().map((row) => row.ticketId)).toEqual(['annas', 'berts-2', 'berts-3', 'berts-4', 'berts-5']);
  });

  // The server throws a ticket nobody redeemed away after two days, at the
  // next nightly prune. A row of an account that never comes back goes too.
  it('lets go of a result once its ticket must be gone', async () => {
    const day = 24 * 60 * 60_000;
    localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify([
      { ticketId: 'stale', actions: ACTIONS, owner: 'anna', at: Date.now() - 4 * day },
      { ticketId: 'fresh', actions: ACTIONS, owner: 'anna', at: Date.now() - day },
    ]));
    signIn('bert');
    await flushHouseRewards({ force: true });
    expect(queued().map((row) => row.ticketId)).toEqual(['fresh']);
  });

  // Rows from before they named an account. Whoever is signed in may ask; a
  // "missing" only says that the fight was not theirs.
  it('tries an old row for each account that signs in, once, until one is paid', async () => {
    localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify([{ ticketId: 'annas', actions: ACTIONS, at: Date.now() }]));
    tickets({ annas: 'anna' });
    signIn('bert');
    expect(houseRewardsWaiting('bert')).toBe(true);
    await flushHouseRewards({ force: true });
    await flushHouseRewards({ force: true });
    expect(asked()).toEqual(['annas']);
    expect(houseRewardsWaiting('bert')).toBe(false);

    signIn('anna');
    expect(houseRewardsWaiting('anna')).toBe(true);
    await flushHouseRewards({ force: true });
    expect(asked()).toEqual(['annas', 'annas']);
    await settled();
  });

  // The session can change between two of them. The second went out as the
  // newcomer's and came back "missing", which was put down to the first.
  it('sends old rows only for the account the sending started with', async () => {
    localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify([
      { ticketId: 'annas-1', actions: ACTIONS, at: Date.now() },
      { ticketId: 'annas-2', actions: ACTIONS, at: Date.now() },
    ]));
    tickets({ 'annas-1': 'anna', 'annas-2': 'anna' });
    const server = supabase.functions.invoke.getMockImplementation();
    supabase.functions.invoke.mockImplementationOnce(async (...args) => {
      const receipt = await server(...args);
      signIn('bert');
      return receipt;
    });
    signIn('anna');
    await flushHouseRewards({ force: true });
    expect(asked()).toEqual(['annas-1']);
    expect(queued().find((row) => row.ticketId === 'annas-2')).not.toHaveProperty('notFor');

    signIn('anna');
    expect(houseRewardsWaiting('anna')).toBe(true);
    await flushHouseRewards({ force: true });
    expect(asked()).toEqual(['annas-1', 'annas-2']);
    await settled();
  });

  // Every try used to restart the three days, and the wait never grew, so one
  // result the server kept failing on was sent every 16 seconds for good.
  it('lets go of a result three days after it was won, however often it was tried', async () => {
    vi.useFakeTimers();
    try {
      const hour = 60 * 60_000;
      signIn('anna');
      supabase.functions.invoke.mockResolvedValue({ data: null, error: new Error('500') });
      localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify([
        { ticketId: 'annas', actions: ACTIONS, owner: 'anna', at: Date.now() - 71 * hour },
      ]));
      await flushHouseRewards({ force: true });
      expect(asked()).toEqual(['annas']);
      expect(houseRewardsWaiting('anna')).toBe(true);
      await vi.advanceTimersByTimeAsync(hour);
      expect(houseRewardsWaiting('anna')).toBe(false);
      await flushHouseRewards({ force: true });
      expect(localStorage.getItem(HOUSE_QUEUE_KEY)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits longer after each send that fails, up to an hour', async () => {
    vi.useFakeTimers();
    try {
      signIn('anna');
      const sent = [];
      supabase.functions.invoke.mockImplementation(async () => {
        sent.push(Date.now());
        return { data: null, error: new Error('500') };
      });
      await verifyHouseResult('annas', ACTIONS, 'anna');
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
      const waits = sent.slice(1).map((at, i) => at - sent[i]);
      expect(waits.slice(0, 4)).toEqual([1, 2, 4, 8].map((n) => n * REWARD_RETRY_MS));
      expect(Math.max(...waits)).toBe(60 * 60_000);
      expect(sent.length).toBeLessThan(40);
    } finally {
      vi.useRealTimers();
    }
  });

  // A page closed while the first send was still out used to leave nothing
  // here, and a request that never reached the server was a win lost.
  it('puts a result away before it is sent, so closing the page cannot lose it', async () => {
    signIn('anna');
    supabase.functions.invoke.mockReturnValueOnce(new Promise(() => {}));
    verifyHouseResult('annas', ACTIONS, 'anna');
    expect(queued()).toMatchObject([{ ticketId: 'annas', actions: ACTIONS, owner: 'anna' }]);
    await vi.waitFor(() => expect(asked()).toEqual(['annas']));

    tickets({ annas: 'anna' });
    window.dispatchEvent(new Event('pagehide'));
    await vi.waitFor(() => expect(asked()).toEqual(['annas', 'annas']));
    await settled();
  });

  it('leaves nothing waiting once the first send is answered', async () => {
    signIn('anna');
    for (const data of [
      { ok: true, replay: false },
      { ok: true, reason: 'capped' },
      { ok: false, won: false, replay: false },
      { ok: false, reason: 'missing' },
      { ok: false, reason: 'pay' },
      { ok: false, reason: 'unfinished' },
    ]) {
      answer(data);
      await expect(verifyHouseResult('annas', ACTIONS, 'anna')).resolves.toEqual(data);
      await settled();
    }
  });

  // The page hides while the first send is out, so the ticket goes twice. The
  // server pays it once and hands the second the same receipt. An answer that
  // comes late must not put a settled result back.
  it('is not put back by a send that fails after another was answered', async () => {
    signIn('anna');
    let fail;
    supabase.functions.invoke.mockReturnValueOnce(new Promise((resolve) => {
      fail = () => resolve({ data: null, error: new Error('gone') });
    }));
    const first = verifyHouseResult('annas', ACTIONS, 'anna');
    await vi.waitFor(() => expect(asked()).toEqual(['annas']));
    tickets({ annas: 'anna' });
    await flushHouseRewards({ force: true });
    await settled();
    fail();
    await expect(first).resolves.toBeNull();
    expect(localStorage.getItem(HOUSE_QUEUE_KEY)).toBeNull();
  });

  it('is sent once and leaves nothing behind when the browser stores nothing', async () => {
    vi.useFakeTimers();
    const before = JSON.stringify([{ ticketId: 'berts', actions: ACTIONS, owner: 'bert', at: Date.now() }]);
    localStorage.setItem(HOUSE_QUEUE_KEY, before);
    const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    try {
      signIn('anna');
      answer({ ok: true, replay: false });
      await expect(verifyHouseResult('paid', ACTIONS, 'anna')).resolves.toMatchObject({ ok: true });
      supabase.functions.invoke.mockResolvedValue({ data: null, error: new Error('offline') });
      await expect(verifyHouseResult('lost', ACTIONS, 'anna')).resolves.toBeNull();
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
      expect(asked()).toEqual(['paid', 'lost']);
      expect(localStorage.getItem(HOUSE_QUEUE_KEY)).toBe(before);
    } finally {
      refuse.mockRestore();
      vi.useRealTimers();
    }
  });

  // The other half of the pay: the Coin Doubler and the night, a second call
  // on the same ticket. It used to go out under whoever was signed in by then,
  // once, with the row already gone.
  describe('the bonus', () => {
    const PAID = { ok: true, replay: false };
    const claimed = () => supabase.rpc.mock.calls.map(([fn, args]) => [fn, args.p_ticket]);

    it('is asked for only as the account that fought, and waits for it', async () => {
      signIn('anna');
      supabase.functions.invoke.mockImplementationOnce(async () => {
        signIn('bert');
        return { data: PAID, error: null };
      });
      await expect(verifyHouseResult('annas', ACTIONS, 'anna')).resolves.toEqual(PAID);
      await flushHouseRewards({ force: true });
      expect(claimed()).toEqual([]);
      expect(queued()).toMatchObject([{ ticketId: 'annas', owner: 'anna', paid: true }]);

      signIn('anna');
      expect(houseRewardsWaiting('anna')).toBe(true);
      await flushHouseRewards({ force: true });
      await settled();
      expect(claimed()).toEqual([['claim_verified_fight_bonus', 'annas']]);
      // The fight itself is not sent again.
      expect(asked()).toEqual(['annas']);
    });

    it('is asked for again when it did not get through', async () => {
      vi.useFakeTimers();
      try {
        signIn('anna');
        answer(PAID);
        supabase.rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') });
        await verifyHouseResult('annas', ACTIONS, 'anna');
        await vi.advanceTimersByTimeAsync(REWARD_RETRY_MS - 1);
        expect(claimed()).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(claimed()).toHaveLength(2);
        expect(localStorage.getItem(HOUSE_QUEUE_KEY)).toBeNull();
        expect(asked()).toEqual(['annas']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('is settled by a refusal', async () => {
      signIn('anna');
      answer({ ok: false, replay: true, mismatch: true, won: false });
      supabase.rpc.mockResolvedValue({ data: { ok: false, reason: 'unverified' }, error: null });
      await verifyHouseResult('annas', ACTIONS, 'anna');
      await settled();
      expect(claimed()).toHaveLength(1);
    });

    // An old row does not say whose it is, but the account it paid is known.
    it('of an old row waits for the account that was paid', async () => {
      localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify([{ ticketId: 'annas', actions: ACTIONS, at: Date.now() }]));
      signIn('anna');
      answer(PAID);
      supabase.rpc.mockResolvedValueOnce({ data: null, error: new Error('offline') });
      await flushHouseRewards({ force: true });
      await vi.waitFor(() => expect(claimed()).toHaveLength(1));
      expect(houseRewardsWaiting('bert')).toBe(false);
      expect(houseRewardsWaiting('anna')).toBe(true);
    });

    it('is still asked for when the browser stores nothing', async () => {
      const refuse = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
      try {
        signIn('anna');
        answer(PAID);
        await verifyHouseResult('annas', ACTIONS, 'anna');
        await vi.waitFor(() => expect(claimed()).toHaveLength(1));
        expect(localStorage.getItem(HOUSE_QUEUE_KEY)).toBeNull();
      } finally {
        refuse.mockRestore();
      }
    });
  });

  it('says whether an account has a result waiting', async () => {
    expect(houseRewardsWaiting('anna')).toBe(false);
    signIn('anna');
    answer({ ok: false, reason: 'early' });
    await verifyHouseResult('annas', ACTIONS, 'anna');
    expect(houseRewardsWaiting('anna')).toBe(true);
    expect(houseRewardsWaiting('bert')).toBe(false);
    localStorage.setItem(HOUSE_QUEUE_KEY, '{nonsense');
    expect(houseRewardsWaiting('anna')).toBe(false);
  });

  it('asks again after the wait, and only while the account is still the one signed in', async () => {
    vi.useFakeTimers();
    try {
      signIn('anna');
      answer({ ok: false, reason: 'early' });
      await verifyHouseResult('annas', ACTIONS, 'anna');
      signIn('bert');
      await vi.advanceTimersByTimeAsync(REWARD_RETRY_MS + 1);
      expect(asked()).toEqual(['annas']);
      await verifyHouseResult('berts', ACTIONS, 'bert');
      await vi.advanceTimersByTimeAsync(REWARD_RETRY_MS + 1);
      expect(asked()).toEqual(['annas', 'berts', 'berts']);
    } finally {
      vi.useRealTimers();
    }
  });

  // The server keeps one ticket open, so a new one closes the last
  // (issue_reward_ticket). Play Again after a send that failed did just that,
  // and the win was then answered as a fight nobody had finished.
  describe('and a new deal', () => {
    const input = (n) => ({ kind: 'house', player_ids: [n], difficulty: 'easy' });
    let log;
    let open;
    // One ticket already played, and what the server does with each request.
    const serve = (failing = []) => {
      log = [];
      open = 't1';
      supabase.functions.invoke.mockImplementation(async (_fn, { body }) => {
        if (body.op === 'issue') {
          if (open) log.push(`close ${open}`);
          open = 't2';
          log.push('issue t2');
          return { data: { ok: true, ticket_id: 't2' }, error: null };
        }
        if (failing.length > 0) {
          log.push(`verify ${body.ticket_id} ${failing.shift()}`);
          return { data: null, error: new Error('offline') };
        }
        const paid = open === body.ticket_id;
        if (paid) open = null;
        log.push(`verify ${body.ticket_id} ${paid ? 'paid' : 'closed'}`);
        return { data: { ok: paid, replay: !paid }, error: null };
      });
    };

    it('is asked for once what is waiting has been sent', async () => {
      signIn('anna');
      serve(['failed']);
      await verifyHouseResult('t1', ACTIONS, 'anna');
      await expect(requestVerifiedHouseDeal(input(1), 'anna')).resolves.toMatchObject({ ticket_id: 't2' });
      expect(log).toEqual(['verify t1 failed', 'verify t1 paid', 'issue t2']);
      await settled();
    });

    // A board left by Menu and opened again has a slot of its own, and does
    // not wait for the send the last one left in flight.
    it('waits for a result whose first send is still out', async () => {
      signIn('anna');
      serve();
      supabase.functions.invoke.mockReturnValueOnce(new Promise(() => {}));
      verifyHouseResult('t1', ACTIONS, 'anna');
      await requestVerifiedHouseDeal(input(2), 'anna');
      expect(log).toEqual(['verify t1 paid', 'issue t2']);
    });

    it('comes all the same when what is waiting fails again', async () => {
      signIn('anna');
      serve(['failed', 'failed']);
      await verifyHouseResult('t1', ACTIONS, 'anna');
      await expect(requestVerifiedHouseDeal(input(3), 'anna')).resolves.toMatchObject({ ticket_id: 't2' });
      expect(log).toEqual(['verify t1 failed', 'verify t1 failed', 'close t1', 'issue t2']);
    });

    // A send can hang for as long as the connection does. The table is not
    // kept empty for it, and the ticket it is about is left open for it.
    it('gives up on the server, and leaves the ticket alone, when a send hangs', async () => {
      vi.useFakeTimers();
      try {
        signIn('anna');
        serve();
        const answered = supabase.functions.invoke.getMockImplementation();
        supabase.functions.invoke.mockImplementation((fn, call) => (
          call.body.op === 'verify' ? new Promise(() => {}) : answered(fn, call)
        ));
        verifyHouseResult('t1', ACTIONS, 'anna');
        const deal = requestVerifiedHouseDeal(input(5), 'anna');
        await vi.advanceTimersByTimeAsync(SEND_FIRST_MS);
        await expect(deal).resolves.toBeNull();
        expect(log).toEqual([]);
        expect(queued()).toMatchObject([{ ticketId: 't1' }]);
      } finally {
        vi.useRealTimers();
      }
    });

    // The board left at the menu while its deal was still waiting. Asked for
    // late, its ticket closed the one of the fight that was being played.
    it('is not asked for once another board has asked', async () => {
      signIn('anna');
      serve();
      let answerFirst;
      supabase.functions.invoke.mockReturnValueOnce(new Promise((resolve) => { answerFirst = resolve; }));
      localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify([
        { ticketId: 't1', actions: ACTIONS, owner: 'anna', at: Date.now() },
      ]));
      const left = requestVerifiedHouseDeal(input(6), 'anna');
      await expect(requestVerifiedHouseDeal(input(7), 'anna')).resolves.toMatchObject({ ticket_id: 't2' });
      answerFirst({ data: null, error: new Error('offline') });
      await expect(left).resolves.toBeNull();
      expect(log).toEqual(['verify t1 paid', 'issue t2']);
    });

    // Kept like a deal, one failure was the answer for every later fight with
    // the same deck until the page was reloaded.
    it('that did not come is asked for again by the next board', async () => {
      signIn('anna');
      serve();
      open = null;
      supabase.functions.invoke.mockResolvedValueOnce({ data: null, error: new Error('offline') });
      await expect(requestVerifiedHouseDeal(input(8), 'anna')).resolves.toBeNull();
      await expect(requestVerifiedHouseDeal(input(8), 'anna')).resolves.toMatchObject({ ticket_id: 't2' });
    });

    // A refusal comes back as an answer, not as a failure, and was kept: one
    // passing fault, and every later fight with that deck went unpaid.
    it.each([
      ['issue', 20], ['lock', 21], ['deck', 22], ['match', 23],
    ])('that was refused (%s) is asked for again by the next board', async (reason, n) => {
      signIn('anna');
      serve();
      open = null;
      supabase.functions.invoke.mockResolvedValueOnce({ data: { ok: false, reason }, error: null });
      await expect(requestVerifiedHouseDeal(input(n), 'anna')).resolves.toEqual({ ok: false, reason });
      await expect(requestVerifiedHouseDeal(input(n), 'anna')).resolves.toMatchObject({ ticket_id: 't2' });
    });

    // The board is an empty table until its deal comes. A brawl's is waited
    // for all the same: it is locked to its match, however late it comes, and
    // a fight dealt here instead would not count.
    it.each([
      ['house', 'is not waited for past a limit', false],
      ['ladder', 'is waited for when it is a brawl\'s', true],
    ])('that hangs (%s) %s', async (kind, _what, waits) => {
      vi.useFakeTimers();
      try {
        signIn('anna');
        supabase.functions.invoke.mockReturnValue(new Promise(() => {}));
        const came = vi.fn();
        requestVerifiedHouseDeal({ ...input(10), kind }, 'anna').then(came);
        await vi.advanceTimersByTimeAsync(DEAL_WAIT_MS - 1);
        expect(came).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        if (waits) expect(came).not.toHaveBeenCalled();
        else expect(came).toHaveBeenCalledWith(null);
      } finally {
        vi.useRealTimers();
      }
    });

    it('is not held up by another account\'s result, nor by a bonus', async () => {
      const waiting = [
        { ticketId: 'berts', actions: ACTIONS, owner: 'bert', at: Date.now() },
        { ticketId: 't0', owner: 'anna', at: Date.now(), paid: true },
      ];
      localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify(waiting));
      signIn('anna');
      serve();
      open = null;
      supabase.rpc.mockReturnValue(new Promise(() => {}));
      await requestVerifiedHouseDeal(input(4), 'anna');
      expect(log).toEqual(['issue t2']);
      expect(queued()).toEqual(waiting);
    });
  });

  // The deal asked for is kept until a board takes it, so that a remount gets
  // the same one. Left by one account and found by the next, whose starter
  // deck is the same, it dealt the newcomer a fight on the first one's ticket.
  it('never hands one account the deal another asked for', async () => {
    const input = { kind: 'house', player_ids: [1, 2, 3], difficulty: 'easy' };
    signIn('anna');
    answer({ ok: true, ticket_id: 'annas' });
    const first = requestVerifiedHouseDeal(input, 'anna');
    expect(requestVerifiedHouseDeal(input, 'anna')).toBe(first);
    await expect(first).resolves.toMatchObject({ ticket_id: 'annas' });

    signIn('bert');
    answer({ ok: true, ticket_id: 'berts' });
    await expect(requestVerifiedHouseDeal(input, 'bert')).resolves.toMatchObject({ ticket_id: 'berts' });
    // Nor a ticket to anyone but the account whose save is being dealt.
    await expect(requestVerifiedHouseDeal({ ...input, difficulty: 'hard' }, 'anna')).resolves.toBeNull();
  });
});

// The function may be older than the page, or newer, and stamps the deal with
// the highest engine both know (houseEngine.js).
describe('the engine a deal is played on', () => {
  const input = { kind: 'house', player_ids: [1, 2, 3], difficulty: 'easy' };
  const dealt = (deal) => supabase.functions.invoke.mockResolvedValue({
    data: { ok: true, ticket_id: 'dealt', seed: 9, deal: { opponent_ids: [1], ...deal } }, error: null,
  });
  beforeEach(() => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't', user: { id: 'anna' } } } });
  });

  it('is one the page named when it asked', async () => {
    dealt({ engine: 3 });
    await requestVerifiedHouseDeal(input, 'anna');
    expect(supabase.functions.invoke).toHaveBeenCalledWith('verify-house-reward', {
      body: { op: 'issue', waves: expect.any(Array), engines: [...HOUSE_ENGINES], ...input },
    });
  });

  it('is version 2 from a function that reads no list, and is played on it', async () => {
    dealt({ engine: 2, modifier: 'boss' });
    await expect(requestVerifiedHouseDeal({ ...input, difficulty: 'normal' }, 'anna')).resolves.toMatchObject({
      ticket_id: 'dealt', deal: { engine: 2 },
    });
  });

  // Last Call starts at one turn on version 3 and at another before it. The
  // poster is up before the deal is asked for, so a deal that would play a night
  // the poster does not describe is not played: the board deals its own, on the
  // page's own table, and the server's ticket is closed for the one that counts it.
  it('is not one that plays tonight another way than the poster says', async () => {
    const lastCall = MODIFIERS.find((row) => row.id === 'last-call');
    const differs = nightOn(lastCall, 2).fatigueFromTurn !== lastCall.fatigueFromTurn;
    dealt({ engine: 2, modifier: 'last-call' });
    const deal = await requestVerifiedHouseDeal({ ...input, difficulty: 'hard' }, 'anna');
    if (!differs) {
      expect(deal).toMatchObject({ ticket_id: 'dealt' });
      return;
    }
    expect(deal).toBeNull();
    supabase.rpc.mockImplementation(async (name) => ({
      data: name === 'issue_reward_ticket' ? { ok: true, ticket_id: 'plain', seed: 1, deal: null } : { ok: true }, error: null,
    }));
    await expect(issueFallbackHouseTicket('house', 'anna')).resolves.toMatchObject({ ticket_id: 'plain' });
    expect(supabase.rpc).toHaveBeenCalledWith('close_reward_ticket', { p_ticket: 'dealt' });
  });

  it('plays Last Call from a function as new as the page', async () => {
    dealt({ engine: 3, modifier: 'last-call' });
    await expect(requestVerifiedHouseDeal({ ...input, rule: 'rough' }, 'anna')).resolves.toMatchObject({ ticket_id: 'dealt' });
  });
});

describe('a house deal the board stopped waiting for', () => {
  const input = { kind: 'house', player_ids: [1, 2, 3], difficulty: 'easy' };
  const signIn = (id) => supabase.auth.getSession.mockResolvedValue({
    data: { session: { access_token: `token-${id}`, user: { id } } },
  });

  it('closes the ticket that arrives late, then opens one with no locked deal', async () => {
    vi.useFakeTimers();
    try {
      signIn('anna');
      let release;
      supabase.functions.invoke.mockReturnValue(new Promise((resolve) => { release = resolve; }));
      supabase.rpc.mockImplementation(async (name) => {
        if (name === 'close_reward_ticket') return { data: { ok: true }, error: null };
        if (name === 'issue_reward_ticket') {
          return { data: { ok: true, ticket_id: 'fallback', seed: 1, deal: null }, error: null };
        }
        return { data: { ok: true }, error: null };
      });

      const asked = requestVerifiedHouseDeal(input, 'anna');
      await vi.advanceTimersByTimeAsync(DEAL_WAIT_MS);
      await expect(asked).resolves.toBeNull();

      const fallback = issueFallbackHouseTicket('house', 'anna');
      release({
        data: { ok: true, ticket_id: 'late', seed: 9, deal: { opponent_ids: [1] } },
        error: null,
      });
      await expect(fallback).resolves.toMatchObject({ ticket_id: 'fallback' });
      expect(supabase.rpc).toHaveBeenCalledWith('close_reward_ticket', { p_ticket: 'late' });
      expect(supabase.rpc).toHaveBeenCalledWith('issue_reward_ticket', { p_kind: 'house' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes a locked ticket the server handed back as a remount replay', async () => {
    signIn('anna');
    supabase.rpc
      .mockResolvedValueOnce({
        data: { ok: true, ticket_id: 'locked', deal: { opponent_ids: [4] } },
        error: null,
      })
      .mockResolvedValueOnce({ data: { ok: true }, error: null })
      .mockResolvedValueOnce({
        data: { ok: true, ticket_id: 'plain', deal: null },
        error: null,
      });
    await expect(issueFallbackHouseTicket('house', 'anna')).resolves.toMatchObject({ ticket_id: 'plain' });
    expect(supabase.rpc).toHaveBeenNthCalledWith(2, 'close_reward_ticket', { p_ticket: 'locked' });
  });

  it('opens no ticket under another account\'s session', async () => {
    signIn('bert');
    await expect(issueFallbackHouseTicket('house', 'anna')).resolves.toBeNull();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('pays an unpaid verified result before opening the unlocked ticket', async () => {
    signIn('anna');
    localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify([
      { ticketId: 'locked', actions: [{ t: 'concede' }], at: Date.now(), owner: 'anna' },
    ]));
    supabase.functions.invoke.mockResolvedValue({ data: { ok: true, replay: false }, error: null });
    supabase.rpc.mockImplementation(async (name) => {
      if (name === 'issue_reward_ticket') {
        return { data: { ok: true, ticket_id: 'plain', seed: 1, deal: null }, error: null };
      }
      return { data: { ok: true }, error: null };
    });
    await expect(issueFallbackHouseTicket('house', 'anna')).resolves.toMatchObject({ ticket_id: 'plain' });
    expect(supabase.functions.invoke).toHaveBeenCalledWith('verify-house-reward', {
      body: { op: 'verify', ticket_id: 'locked', actions: [{ t: 'concede' }] },
    });
    expect(supabase.rpc).toHaveBeenCalledWith('issue_reward_ticket', { p_kind: 'house' });
  });

  // Each try is a whole replay on the server, and one inside the floor is
  // refused until the floor has passed.
  it('spaces its tries out while the server says the last fight was too short', async () => {
    vi.useFakeTimers();
    try {
      signIn('anna');
      localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify([
        { ticketId: 'locked', actions: [{ t: 'concede' }], at: Date.now(), owner: 'anna' },
      ]));
      supabase.functions.invoke.mockResolvedValue({ data: { ok: false, reason: 'early' }, error: null });
      const asked = issueFallbackHouseTicket('house', 'anna');
      await vi.advanceTimersByTimeAsync(40_000);
      await expect(asked).resolves.toBeNull();
      expect(supabase.functions.invoke.mock.calls.length).toBeLessThanOrEqual(10);
      expect(supabase.rpc).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not wait forever on a hung unpaid redeem', async () => {
    vi.useFakeTimers();
    try {
      signIn('anna');
      localStorage.setItem(HOUSE_QUEUE_KEY, JSON.stringify([
        { ticketId: 'locked', actions: [{ t: 'concede' }], at: Date.now(), owner: 'anna' },
      ]));
      supabase.functions.invoke.mockReturnValue(new Promise(() => {}));
      const fallback = issueFallbackHouseTicket('house', 'anna');
      await vi.advanceTimersByTimeAsync(FALLBACK_CLOSE_MS + 50);
      await expect(fallback).resolves.toBeNull();
      expect(supabase.rpc).not.toHaveBeenCalledWith('issue_reward_ticket', { p_kind: 'house' });
    } finally {
      vi.useRealTimers();
    }
  });
});
