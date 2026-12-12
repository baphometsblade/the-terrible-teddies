import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/utils/supabaseClient';
import { REWARD_RETRY_MS } from './rewardTicket';
import { syncConvenience, syncPackWin } from './packSync';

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
});

// buy_convenience raises its refusals (PT403, which PostgREST turns into an
// error with that code and the raise's text as its message). The two that
// say the server took nothing are named for the store; everything else is
// the null it always was.
describe('syncConvenience', () => {
  const signedIn = () => supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't' } } });
  const refused = (code, message) => supabase.rpc.mockResolvedValue({ data: null, error: { code, message, details: null, hint: null } });

  it('asks the server with the nonce and the sku, and hands back its receipt', async () => {
    signedIn();
    const receipt = { ok: true, replay: false, charged: 80, balance: 420 };
    supabase.rpc.mockResolvedValue({ data: receipt, error: null });
    expect(await syncConvenience('instant_open-Mon Dec 07 2026', 'instant_open')).toEqual(receipt);
    expect(supabase.rpc).toHaveBeenCalledWith('buy_convenience', { p_nonce: 'instant_open-Mon Dec 07 2026', p_sku: 'instant_open' });
  });

  it('does not call the server with nobody signed in', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: null } });
    expect(await syncConvenience('n', 'storage')).toBeNull();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('says the account already holds an unlock the server refuses as already owned', async () => {
    signedIn();
    refused('PT403', 'already owned');
    expect(await syncConvenience('n', 'instant_open')).toEqual({ ok: true, owned: true });
  });

  it('says the pool could not pay when the server refuses with not enough gems', async () => {
    signedIn();
    refused('PT403', 'not enough gems');
    expect(await syncConvenience('n', 'storage')).toEqual({ ok: false, short: true });
  });

  it('reads the message however it is cased', async () => {
    signedIn();
    refused('PT403', 'Already Owned');
    expect(await syncConvenience('n', 'deck_slots')).toEqual({ ok: true, owned: true });
  });

  it('tells nothing else apart: another PT403, another code, a failed call, an empty answer', async () => {
    signedIn();
    for (const [code, message] of [
      ['PT403', 'no walk to skip'],
      ['PT429', 'already owned'],
      ['P0001', 'not enough gems'],
      ['PGRST202', 'Could not find the function'],
      [undefined, 'Failed to fetch'],
    ]) {
      refused(code, message);
      expect(await syncConvenience('n', 'storage'), `${code} ${message}`).toBeNull();
    }
    supabase.rpc.mockResolvedValue({ data: null, error: null });
    expect(await syncConvenience('n', 'storage')).toBeNull();
    supabase.rpc.mockResolvedValue({ data: null, error: { code: 'PT403' } });
    expect(await syncConvenience('n', 'storage')).toBeNull();
  });
});
