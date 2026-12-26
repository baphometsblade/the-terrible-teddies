import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/utils/supabaseClient';
import { REWARD_RETRY_MS } from './rewardTicket';
import { closeRewardTicket, issueRewardTicket, syncPackWin } from './packSync';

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
