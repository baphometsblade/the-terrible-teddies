import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/utils/supabaseClient';
import { flushHouseRewards, requestVerifiedHouseDeal, verifyHouseResult } from './houseClient';
import { HOUSE_QUEUE_KEY, houseRewardsWaiting, REWARD_RETRY_MS } from './rewardTicket';

vi.mock('@/utils/supabaseClient', () => ({
  supabase: {
    auth: { getSession: vi.fn() },
    functions: { invoke: vi.fn() },
  },
}));

afterEach(() => {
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
    expect(localStorage.getItem(HOUSE_QUEUE_KEY)).toBeNull();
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
    expect(localStorage.getItem(HOUSE_QUEUE_KEY)).toBeNull();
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
