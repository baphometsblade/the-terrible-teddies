import { describe, expect, it, vi, beforeEach } from 'vitest';

const rpc = vi.fn();
const getSession = vi.fn();

vi.mock('@/utils/supabaseClient', () => ({
  supabase: { rpc: (...args) => rpc(...args), auth: { getSession: () => getSession() } },
}));

vi.mock('@/lib/gemCharge', () => ({
  sessionIsFor: () => true,
}));

const { claimChallengeOnServer, serverPaid } = await import('./rewardClaimClient');

describe('reward claim client', () => {
  beforeEach(() => {
    rpc.mockReset();
    getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  });

  it('sends only the challenge id', async () => {
    rpc.mockResolvedValue({ data: { ok: true, coins: 60 }, error: null });
    await expect(claimChallengeOnServer('d1')).resolves.toEqual({ ok: true, coins: 60 });
    expect(rpc).toHaveBeenCalledWith('claim_challenge', { p_id: 'd1' });
  });

  it('treats a missing answer as unavailable and a refusal as final', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    await expect(claimChallengeOnServer('d1')).resolves.toEqual({ unavailable: true });
    rpc.mockResolvedValue({ data: null, error: { message: 'network' } });
    await expect(claimChallengeOnServer('d1')).resolves.toEqual({ failed: true });
    rpc.mockResolvedValue({ data: null, error: null });
    await expect(claimChallengeOnServer('d1')).resolves.toEqual({ unavailable: true });
    rpc.mockResolvedValue({ data: { ok: false, reason: 'short' }, error: null });
    await expect(claimChallengeOnServer('d1')).resolves.toEqual({ ok: false, reason: 'short' });
    expect(serverPaid(null)).toBe(false);
    expect(serverPaid({ ok: true, coins: 0, replay: true })).toBe(true);
  });
});
