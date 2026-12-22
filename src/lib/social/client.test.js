import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../supabase.js';
import {
  challengeFriend, finishVerifiedLadder, redeemFriendInvite, reportLadderResult, ticketFrom, reasonText, isMissingRpc,
  loadWeekly, unpublishGhost,
} from './client.js';
import { LADDER_RETRY_MS } from '../rewardTicket.js';

vi.mock('../supabase.js', () => ({ supabase: { rpc: vi.fn(), auth: { getSession: vi.fn() } } }));

afterEach(() => {
  vi.clearAllMocks();
  // A queued answer a failed test never asked for would be the next test's.
  supabase.rpc.mockReset();
});

describe('ladder client', () => {
  it('retries a result the server says arrived too fast, and not a booked one', async () => {
    const wait = vi.fn(() => Promise.resolve());
    supabase.rpc
      .mockResolvedValueOnce({ data: { ok: false, reason: 'early' }, error: null })
      .mockResolvedValueOnce({ data: { ok: true, won: true, delta: 12, rating: 1012 }, error: null });
    const receipt = await reportLadderResult('match-1', true, wait);
    expect(wait).toHaveBeenCalledWith(LADDER_RETRY_MS);
    expect(LADDER_RETRY_MS).toBeGreaterThan(15_000);
    expect(receipt.delta).toBe(12);
    expect(supabase.rpc).toHaveBeenNthCalledWith(1, 'report_ladder_result', {
      p_match_id: 'match-1', p_won: true,
    });
    expect(supabase.rpc).toHaveBeenCalledTimes(2);
  });

  it('shows a verified receipt without reporting the win again', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    const receipt = await finishVerifiedLadder('match-9', { ok: true, won: true, delta: 12, rating: 1012 }, 3);
    expect(receipt).toMatchObject({ ok: true, delta: 12, match_id: 'match-9' });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith('set_match_taunt', { p_match_id: 'match-9', p_taunt: 3 });
    expect(supabase.rpc).not.toHaveBeenCalledWith('report_ladder_result', expect.anything());
  });

  it('treats a missing function as the ladder being closed', async () => {
    expect(isMissingRpc({ code: 'PGRST202' })).toBe(true);
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'missing' }, status: 404 });
    const board = await loadWeekly();
    expect(board.unavailable).toBe(true);
    expect(board.rows).toEqual([]);
  });

  it('takes the deck off the bar with no arguments, and reads a deck that was not there as done', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true, removed: true }, error: null });
    expect(await unpublishGhost()).toEqual({ ok: true, removed: true });
    expect(supabase.rpc).toHaveBeenCalledWith('unpublish_ghost', undefined);

    // Nothing to take down is the same outcome, not a failure to report.
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true, removed: false }, error: null });
    expect(await unpublishGhost()).toEqual({ ok: true, removed: false });

    // Before the migration lands the function does not exist.
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'missing' }, status: 404 });
    const missing = await unpublishGhost();
    expect(missing).toEqual({ ok: false, reason: 'unavailable' });
    expect(reasonText(missing)).toMatch(/ladder|bar/i);
  });

  it('sends an invite only while the account it belongs to is the one signed in', async () => {
    const signedInAs = (id) => supabase.auth.getSession.mockResolvedValue({ data: { session: id ? { user: { id } } : null } });
    supabase.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    for (const who of ['bo', null]) {
      signedInAs(who);
      expect(await redeemFriendInvite('abcdef123456', 'ada')).toEqual({ ok: false, reason: 'unsent' });
    }
    expect(supabase.rpc).not.toHaveBeenCalled();
    signedInAs('ada');
    expect(await redeemFriendInvite('abcdef123456', 'ada')).toEqual({ ok: true });
    expect(supabase.rpc).toHaveBeenCalledWith('redeem_friend_invite', { p_code: 'abcdef123456' });
  });

  it('reads a ticket and a reason', () => {
    expect(ticketFrom({
      ok: true, match_id: 'm', rival_name: 'Ada', label: 'Saved deck',
      deck: [1, 2], rival_rating: 1000, your_rating: 1000, kind: 'queue',
    }).deck).toEqual([1, 2]);
    expect(ticketFrom({ ok: false, reason: 'empty' })).toBeNull();
    // 'capped' from a caller that does not say where it asked. It used to be
    // the ladder's "fought enough this week", which a follow limit, a full
    // gang, the cup and an invite's uses all borrowed and none of them meant;
    // now it is true of all of them (refusalCopy.test.js has the rest).
    expect(reasonText({ reason: 'capped' })).toMatch(/as many as the bar allows/);
    expect(reasonText({ reason: 'capped' })).not.toMatch(/fought|week/i);
    expect(reasonText({ reason: 'server', message: 'Deck must be 10 cards' })).toBe('Deck must be 10 cards');
  });

  it('deals a ghost challenge now and leaves a live one for PvP', async () => {
    supabase.rpc.mockResolvedValueOnce({
      data: {
        ok: true, mode: 'ghost', match_id: 'm', rival_name: 'Ada', label: 'Saved deck',
        deck: [1, 2], rival_rating: 1000, your_rating: 1000, kind: 'challenge',
        seam: 'ladder_matches',
      },
      error: null,
    });
    const ghost = await challengeFriend('friend-1', 'ghost');
    expect(supabase.rpc).toHaveBeenCalledWith('challenge_friend', { p_friend: 'friend-1', p_mode: 'ghost' });
    expect(ghost.ticket.deck).toEqual([1, 2]);

    supabase.rpc.mockResolvedValueOnce({
      data: { ok: true, mode: 'live', challenge_id: 'c', status: 'open', seam: 'friend_challenges' },
      error: null,
    });
    const live = await challengeFriend('friend-1', 'LIVE');
    expect(live.seam).toBe('friend_challenges');
    expect(live.ticket).toBeUndefined();
    expect(live.deck).toBeUndefined();
  });
});
