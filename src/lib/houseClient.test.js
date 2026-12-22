import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/utils/supabaseClient';
import {
  ISSUE_TIMEOUT_MS, VERIFY_TIMEOUT_MS, consumeHouseDeal, flushHouseRewards, requestVerifiedHouseDeal, verifyHouseResult,
} from './houseClient';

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
      timeout: VERIFY_TIMEOUT_MS,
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

// The board deals once the server answers, and the next fight asks again only
// when the last answer was used (consumeHouseDeal) or was no deal at all.
describe('requestVerifiedHouseDeal', () => {
  const input = { kind: 'house', player_ids: [1, 2, 3], difficulty: 'normal', rule: 'standard', nightly: null };
  const ticket = { ok: true, ticket_id: 't-1', seed: 7, deal: { opponent_ids: [1], player_ids: [1] } };
  const signedIn = () => supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 't' } } });

  it('asks once for a fight, however many times the board\'s deal effect runs', async () => {
    signedIn();
    supabase.functions.invoke.mockResolvedValue({ data: ticket, error: null });
    const first = requestVerifiedHouseDeal(input);
    const second = requestVerifiedHouseDeal(input);
    expect(second).toBe(first);
    expect(await first).toEqual(ticket);
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(1);
    consumeHouseDeal();
    // The fight is dealt: the next one gets a ticket of its own.
    await requestVerifiedHouseDeal(input);
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(2);
  });

  it('puts a deadline on the request, so a dead connection falls back to the board\'s own deal', async () => {
    signedIn();
    supabase.functions.invoke.mockResolvedValue({ data: ticket, error: null });
    consumeHouseDeal();
    await requestVerifiedHouseDeal({ ...input, difficulty: 'hard' });
    expect(supabase.functions.invoke).toHaveBeenLastCalledWith('verify-house-reward', {
      body: { op: 'issue', ...input, difficulty: 'hard' },
      timeout: ISSUE_TIMEOUT_MS,
    });
    expect(ISSUE_TIMEOUT_MS).toBeGreaterThan(0);
    expect(ISSUE_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });

  it('does not hand a failed answer to the next fight with the same deck', async () => {
    signedIn();
    consumeHouseDeal();
    supabase.functions.invoke.mockResolvedValueOnce({ data: null, error: new Error('502') });
    expect(await requestVerifiedHouseDeal(input)).toBeNull();
    supabase.functions.invoke.mockResolvedValueOnce({ data: ticket, error: null });
    expect(await requestVerifiedHouseDeal(input)).toEqual(ticket);
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(2);
  });

  it('does not keep a refusal either, but still shares one in flight', async () => {
    signedIn();
    consumeHouseDeal();
    supabase.functions.invoke.mockResolvedValueOnce({ data: { ok: false, reason: 'slow' }, error: null });
    const first = requestVerifiedHouseDeal(input);
    expect(requestVerifiedHouseDeal(input)).toBe(first);
    expect(await first).toEqual({ ok: false, reason: 'slow' });
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(1);
    supabase.functions.invoke.mockResolvedValueOnce({ data: ticket, error: null });
    expect(await requestVerifiedHouseDeal(input)).toEqual(ticket);
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(2);
  });

  it('makes no request without a session, and then asks again once there is one', async () => {
    consumeHouseDeal();
    supabase.auth.getSession.mockResolvedValue({ data: { session: null } });
    expect(await requestVerifiedHouseDeal(input)).toBeNull();
    expect(supabase.functions.invoke).not.toHaveBeenCalled();
    signedIn();
    supabase.functions.invoke.mockResolvedValue({ data: ticket, error: null });
    expect(await requestVerifiedHouseDeal(input)).toEqual(ticket);
  });
});
