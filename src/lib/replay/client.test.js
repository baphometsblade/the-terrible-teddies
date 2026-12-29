import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/utils/supabaseClient';
import { listReplays, loadReplay, saveReplay } from './client.js';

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

describe('a replay save that does not land', () => {
  it('reports a refused save without the log, the names or a share code', async () => {
    const sentry = await import('../sentry.js');
    const spy = vi.spyOn(sentry, 'captureSentry').mockImplementation(() => {});
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue(session('user-jwt'));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      json: async () => ({ ok: false, error: 'deck' }),
    });
    await expect(saveReplay({ names: ['Secret Name', 'Chuck'], hash: 'abc' })).resolves.toEqual({ ok: false, error: 'deck' });
    expect(spy).toHaveBeenCalledTimes(1);
    const [error, context] = spy.mock.calls[0];
    expect(String(error.message)).toBe('replay-save deck');
    expect(String(error.message)).not.toMatch(/Secret Name|Chuck|abc/);
    expect(context).toBe('replay-save');
  });

  it('does not report a signed-out save', async () => {
    const sentry = await import('../sentry.js');
    const spy = vi.spyOn(sentry, 'captureSentry').mockImplementation(() => {});
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue(session(null));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      json: async () => ({ ok: false, error: 'auth' }),
    });
    await saveReplay({ kind: 'house' });
    expect(spy).not.toHaveBeenCalled();
  });
});
