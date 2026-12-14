import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/utils/supabaseClient';
import { flushHouseRewards, verifyHouseResult } from './houseClient';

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
