import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../supabase.js';
import { loadBlockedPlayers, unblockPlayer } from './client.js';

vi.mock('../supabase.js', () => ({ supabase: { rpc: vi.fn() } }));

afterEach(() => {
  vi.clearAllMocks();
  // A queued answer a failed test never asked for would be the next test's.
  supabase.rpc.mockReset();
});

// The Blocked list in the Friends panel reads list_blocked_players
// (20261212180000), which a server that has not had the migration does not
// have. These pin what the panel is told in each case, since it shows nothing
// and says nothing for all but the first.
describe('the blocked list', () => {
  it('reads list_blocked_players with no arguments and hands the rows over as they came', async () => {
    const rows = [
      { user_id: 'b1', username: 'Dana', blocked_at: '2026-12-12T10:00:00Z' },
      { user_id: 'b2', username: 'Eli', blocked_at: '2026-12-11T10:00:00Z' },
    ];
    supabase.rpc.mockResolvedValueOnce({ data: rows, error: null });
    expect(await loadBlockedPlayers()).toEqual({ rows });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith('list_blocked_players', undefined);
  });

  it('reads nobody blocked as an empty list, and an answer that is no list as one too', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: [], error: null });
    expect(await loadBlockedPlayers()).toEqual({ rows: [] });
    supabase.rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(await loadBlockedPlayers()).toEqual({ rows: [] });
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    expect(await loadBlockedPlayers()).toEqual({ rows: [] });
  });

  it('answers unavailable, with no rows, from a server that has not got the function', async () => {
    // PostgREST's own answer, its schema cache's, Postgres's and a bare 404.
    for (const [error, status] of [
      [{ code: 'PGRST202', message: 'Could not find the function' }, 404],
      [{ code: 'PGRST205', message: 'not found' }, 404],
      [{ code: '42883', message: 'function does not exist' }, 400],
      [{ code: '42P01', message: 'relation does not exist' }, 400],
      [{ message: 'Not Found' }, 404],
    ]) {
      supabase.rpc.mockResolvedValueOnce({ data: null, error, status });
      expect(await loadBlockedPlayers()).toEqual({ unavailable: true, rows: [] });
    }
  });

  it('answers an error, with no rows, for any other failure, so the panel can tell it from a missing function', async () => {
    // A session that ended is said as that; where the server gave nothing for a
    // player to read, the line is this list's own, not the pals' one.
    supabase.rpc.mockResolvedValueOnce({
      data: null, error: { code: 'PT401', message: 'not signed in' }, status: 401,
    });
    expect(await loadBlockedPlayers()).toEqual({ error: 'Your session ended. Sign in again.', rows: [] });
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'XX000' }, status: 500 });
    expect(await loadBlockedPlayers()).toEqual({ error: 'Could not load your blocked list.', rows: [] });
  });
});

describe('lifting a block', () => {
  it('asks unblock_player for the one player, by the id the list gave', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: { ok: true }, error: null });
    expect(await unblockPlayer('b2')).toEqual({ ok: true });
    expect(supabase.rpc).toHaveBeenCalledWith('unblock_player', { p_user: 'b2' });
  });
});
