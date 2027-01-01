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

  it('treats a missing answer as no receipt', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await expect(claimChallengeOnServer('d1')).resolves.toBeNull();
    expect(serverPaid(null)).toBe(false);
    expect(serverPaid({ ok: true, coins: 0, replay: true })).toBe(true);
  });
});
