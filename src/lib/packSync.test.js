import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/utils/supabaseClient';
import { REWARD_RETRY_MS } from './rewardTicket';
import {
  PACK_ROLL_MS, closeRewardTicket, dropRoll, issueRewardTicket, keepRoll, keptRoll, requestPackRoll, syncPackWin,
} from './packSync';

vi.mock('@/utils/supabaseClient', () => ({
  supabase: { auth: { getSession: vi.fn() }, rpc: vi.fn() },
}));

afterEach(() => {
  vi.clearAllMocks();
});

describe('syncPackWin', () => {
  it('retries once when the server says the ticket is still too new', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't' } } });
    supabase.rpc
      .mockResolvedValueOnce({ data: { ok: false, reason: 'early' }, error: null })
      .mockResolvedValueOnce({ data: { ok: true, counted: true }, error: null });
    const wait = vi.fn(() => Promise.resolve());
    const receipt = await syncPackWin('ticket-1', wait);
    expect(wait).toHaveBeenCalledWith(REWARD_RETRY_MS);
    expect(receipt.counted).toBe(true);
    expect(supabase.rpc).toHaveBeenNthCalledWith(1, 'record_pack_win', { p_ticket: 'ticket-1' });
    expect(supabase.rpc).toHaveBeenCalledTimes(2);
  });

  it('does not call the server without a ticket or a session', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: null } });
    expect(await syncPackWin('ticket-1', vi.fn())).toBeNull();
    expect(await syncPackWin(null, vi.fn())).toBeNull();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('does not redeem a win under another account\'s session', async () => {
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { access_token: 't', user: { id: 'bert' } } },
    });
    expect(await syncPackWin('ticket-1', vi.fn(), 'anna')).toBeNull();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});

describe('issueRewardTicket and closeRewardTicket', () => {
  it('opens and closes a ticket only for the account the fight was dealt for', async () => {
    supabase.auth.getSession.mockResolvedValue({
      data: { session: { access_token: 't', user: { id: 'anna' } } },
    });
    supabase.rpc.mockResolvedValue({ data: { ok: true, ticket_id: 't1', deal: null }, error: null });
    await expect(issueRewardTicket('house', 'anna')).resolves.toMatchObject({ ticket_id: 't1' });
    await expect(closeRewardTicket('t1', 'anna')).resolves.toMatchObject({ ok: true });

    supabase.auth.getSession.mockResolvedValue({
      data: { session: { access_token: 't', user: { id: 'bert' } } },
    });
    supabase.rpc.mockClear();
    await expect(issueRewardTicket('house', 'anna')).resolves.toBeNull();
    await expect(closeRewardTicket('t1', 'anna')).resolves.toBeNull();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});

describe('requestPackRoll', () => {
  const signedIn = { data: { session: { access_token: 't', user: { id: 'anna' } } } };
  const receipt = (id) => ({ ok: true, card_ids: [id], kept_ids: [id], coins: 0, pity: 1, replay: false });
  const nobodyKnows = { unanswered: true };
  // Each call waits until the test answers it.
  let asked;
  beforeEach(() => {
    vi.useFakeTimers();
    asked = [];
    supabase.auth.getSession.mockResolvedValue(signedIn);
    supabase.rpc.mockReset();
    supabase.rpc.mockImplementation(() => new Promise((resolve, reject) => { asked.push({ resolve, reject }); }));
  });
  afterEach(() => { vi.useRealTimers(); });

  const roll = () => {
    const seen = { answer: undefined };
    requestPackRoll('pack-n1', 'regular', 'anna').then((answer) => { seen.answer = answer; });
    return seen;
  };
  const pass = (ms) => vi.advanceTimersByTimeAsync(ms);

  it('gives up on a server that never answers, after asking twice for the same roll', async () => {
    const seen = roll();
    await pass(PACK_ROLL_MS - 1);
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(supabase.rpc).toHaveBeenCalledTimes(2);
    expect(supabase.rpc.mock.calls[1]).toEqual(supabase.rpc.mock.calls[0]);
    expect(supabase.rpc.mock.calls[0]).toEqual(['settle_pack_open', { p_nonce: 'pack-n1', p_source: 'regular' }]);
    await pass(PACK_ROLL_MS - 1);
    expect(seen.answer).toBeUndefined();
    await pass(1);
    expect(seen.answer).toEqual(nobodyKnows);
    expect(PACK_ROLL_MS * 2).toBeLessThanOrEqual(12000);
  });

  it('takes the first request\'s receipt when it is only slow, and the second\'s when the first is lost', async () => {
    const slow = roll();
    await pass(PACK_ROLL_MS + 500);
    asked[0].resolve({ data: receipt('7'), error: null });
    await pass(0);
    expect(slow.answer).toEqual(receipt('7'));

    asked.length = 0;
    const lost = roll();
    await pass(PACK_ROLL_MS + 500);
    asked[0].resolve({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' }, status: 0 });
    await pass(500);
    expect(lost.answer).toBeUndefined();
    asked[1].resolve({ data: { ...receipt('8'), replay: true }, error: null });
    await pass(0);
    expect(lost.answer).toEqual({ ...receipt('8'), replay: true });
  });

  it('takes a refusal at its word, and a dropped request for what it is', async () => {
    const refused = roll();
    await pass(0);
    asked[0].resolve({ data: null, error: { message: 'slow down', code: 'PT429' }, status: 429 });
    await pass(0);
    expect(refused.answer).toEqual({ refused: 'slow' });

    const dropped = roll();
    await pass(0);
    asked[1].resolve({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' }, status: 0 });
    await pass(0);
    expect(dropped.answer).toEqual(nobodyKnows);

    const threw = roll();
    await pass(0);
    asked[2].reject(new Error('AbortError'));
    await pass(0);
    expect(threw.answer).toEqual(nobodyKnows);

    const gateway = roll();
    await pass(0);
    asked[3].resolve({ data: null, error: { message: 'upstream request timeout' }, status: 504 });
    await pass(0);
    expect(gateway.answer).toEqual(nobodyKnows);
    expect(supabase.rpc).toHaveBeenCalledTimes(4);
  });

  it('sends nothing for a session that turns up after the pack was opened without it', async () => {
    let found;
    supabase.auth.getSession.mockImplementation(() => new Promise((resolve) => { found = [...(found ?? []), resolve]; }));
    const seen = roll();
    await pass(PACK_ROLL_MS * 2);
    expect(seen.answer).toEqual(nobodyKnows);
    found.forEach((resolve) => resolve(signedIn));
    await pass(0);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});

describe('the rolls kept beside the save', () => {
  afterEach(() => { localStorage.clear(); });

  it('are owed to their own account and kind of pack, oldest first, until they are dealt', () => {
    keepRoll('anna', 'regular', 'n1');
    keepRoll('anna', 'premium', 'n2');
    keepRoll('bert', 'regular', 'n3');
    keepRoll('anna', 'regular', 'n4');
    expect([keptRoll('anna', 'regular'), keptRoll('anna', 'premium'), keptRoll('bert', 'regular')]).toEqual(['n1', 'n2', 'n3']);
    dropRoll('n0');
    expect(keptRoll('anna', 'regular')).toBe('n1');
    dropRoll('n1');
    expect([keptRoll('anna', 'regular'), keptRoll('anna', 'premium')]).toEqual(['n4', 'n2']);
    for (const nonce of ['n2', 'n3', 'n4']) dropRoll(nonce);
    expect(localStorage).toHaveLength(0);
  });

  it('are nobody else\'s while a pack waits on them, and owed again once the page that asked must be gone', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      keepRoll('anna', 'regular', 'n1', { out: true });
      vi.advanceTimersByTime(PACK_ROLL_MS * 2);
      expect(keptRoll('anna', 'regular')).toBeNull();
      vi.advanceTimersByTime(PACK_ROLL_MS);
      expect(keptRoll('anna', 'regular')).toBe('n1');
      // Answered for sooner, it is owed at once.
      keepRoll('anna', 'regular', 'n1', { out: true });
      keepRoll('anna', 'regular', 'n1');
      expect(keptRoll('anna', 'regular')).toBe('n1');
      // A clock put back does not lock it away.
      keepRoll('anna', 'regular', 'n1', { out: true });
      vi.setSystemTime(Date.now() - 24 * 60 * 60 * 1000);
      expect(keptRoll('anna', 'regular')).toBe('n1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('last as long as the page where the browser stores nothing', async () => {
    vi.resetModules();
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    try {
      const fresh = await import('./packSync');
      fresh.keepRoll('anna', 'regular', 'n1');
      expect(fresh.keptRoll('anna', 'regular')).toBe('n1');
      fresh.dropRoll('n1');
      expect(fresh.keptRoll('anna', 'regular')).toBeNull();
    } finally {
      blocked.mockRestore();
    }
  });

  it('are none when what is stored cannot be read', () => {
    for (const junk of ['', 'null', '[]', '"n1"', '{oops', '{"anna:regular":7}', '{"n1":null}', '{"n1":{"of":7}}']) {
      localStorage.setItem('terrible-teddies-pack-rolls', junk);
      expect(keptRoll('anna', 'regular')).toBeNull();
    }
    keepRoll('anna', 'regular', 'n1');
    expect(keptRoll('anna', 'regular')).toBe('n1');
  });
});
