import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/utils/supabaseClient';
import { listReplays, loadReplay } from './client.js';

afterEach(() => {
  vi.restoreAllMocks();
});

const session = (access_token) => ({ data: { session: access_token ? { access_token, user: { id: 'user-1' } } : null } });

describe('replay_mine before a session', () => {
  it('does not call the replay function without a session', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue(session(null));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(listReplays()).resolves.toEqual({ ok: false, rows: [] });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('calls replay mine with the session token once someone is signed in', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue(session('user-jwt'));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      json: async () => ({ ok: true, rows: [{ id: 'night-1' }] }),
    });
    await expect(listReplays()).resolves.toEqual({ ok: true, rows: [{ id: 'night-1' }] });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toMatch(/\/functions\/v1\/replay$/);
    expect(init.headers.authorization).toBe('Bearer user-jwt');
    expect(JSON.parse(init.body)).toEqual({ op: 'mine' });
  });

  it('still opens a public tape with the anon key when nobody is signed in', async () => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue(session(null));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      json: async () => ({ ok: true, id: 'tape-1' }),
    });
    await loadReplay({ code: 'abc123' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0];
    expect(init.headers.authorization.startsWith('Bearer ')).toBe(true);
    expect(init.headers.authorization).not.toBe('Bearer user-jwt');
    expect(JSON.parse(init.body).op).toBe('open');
  });
});
