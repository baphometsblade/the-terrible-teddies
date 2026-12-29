import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/utils/supabaseClient';
import { onNightMarked } from './marks.js';
import { listReplays, loadReplay, REPLAY_TIMEOUT_MS, shareReplay, starReplay, unshareReplay } from './client.js';

afterEach(() => {
  vi.useRealTimers();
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

// The three are granted to signed-in players only, so an anon bearer's refusal
// comes from the database and reads as a fault. The page can say it itself.
describe('a star or a share before a session', () => {
  it.each([
    ['star', () => starReplay('night-1', true)],
    ['share', () => shareReplay('night-1', 'public')],
    ['unshare', () => unshareReplay('night-1')],
  ])('%s is refused as signed out, and nothing is sent', async (_, ask) => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue(session(null));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ status: 200, json: async () => ({ ok: false, error: 'server' }) });
    await expect(ask()).resolves.toEqual({ ok: false, error: 'auth' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// Whatever comes back, the page is told in the function's own words: `ok`, and
// a reason it has a line for.
describe('an answer that is not ours', () => {
  const answers = (status, body) => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue(session('user-jwt'));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ status, json: async () => { if (body === undefined) throw new SyntaxError('not json'); return body; } });
  };

  it.each([
    ["the gateway's refusal of a token", 401, { code: 401, message: 'Invalid JWT' }, 'auth'],
    ['a refusal at the door', 403, { msg: 'forbidden' }, 'auth'],
    ['a function that did not start', 503, { code: 'BOOT_ERROR', message: 'Function failed to start' }, 'server'],
    ['a function that is not there', 404, { error: 'Function not found', message: 'Requested function was not found' }, 'server'],
    ['a page instead of an answer', 502, undefined, 'server'],
    ['nothing at all', 200, null, 'server'],
  ])('%s', async (_, status, body, error) => {
    answers(status, body);
    await expect(starReplay('night-1', true)).resolves.toEqual({ ok: false, error });
  });

  it('passes on what the function did say, refusals included', async () => {
    answers(401, { ok: false, error: 'auth' });
    await expect(starReplay('night-1', true)).resolves.toEqual({ ok: false, error: 'auth' });
    answers(200, { ok: false, error: 'full' });
    await expect(starReplay('night-1', true)).resolves.toEqual({ ok: false, error: 'full' });
  });
});

// The list a night was opened from is still on the page behind it.
describe('a star or a share the bar took', () => {
  const answer = (body) => {
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue(session('user-jwt'));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ status: 200, json: async () => body });
  };
  const heard = [];
  let stop;
  beforeEach(() => { heard.length = 0; stop = onNightMarked((id, marks) => heard.push([id, marks])); });
  afterEach(() => stop());

  it('is told to whoever lists the night', async () => {
    answer({ ok: true, code: 'abc' });
    await starReplay('night-1', true);
    await shareReplay('night-1', 'public');
    await unshareReplay('night-1');
    await starReplay('night-1', false);
    expect(heard).toEqual([
      ['night-1', { starred: true }],
      ['night-1', { privacy: 'public' }],
      ['night-1', { privacy: 'participants' }],
      ['night-1', { starred: false }],
    ]);
  });

  it('is not told when it was refused', async () => {
    answer({ ok: false, error: 'full' });
    await expect(starReplay('night-1', true)).resolves.toEqual({ ok: false, error: 'full' });
    await shareReplay('night-1', 'public');
    await unshareReplay('night-1');
    expect(heard).toEqual([]);
  });
});

describe('a bar that does not answer', () => {
  it('gives up on a request that never comes back, and lets go of it', async () => {
    vi.useFakeTimers();
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue(session('user-jwt'));
    let signal;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_, init) => {
      signal = init.signal;
      return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new DOMException('gone', 'AbortError'))); });
    });
    const answer = loadReplay({ id: 'night-1' });
    await vi.advanceTimersByTimeAsync(REPLAY_TIMEOUT_MS - 1);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    await expect(answer).resolves.toEqual({ ok: false, error: 'unreachable' });
  });

  // Reading the session refreshes an expired token over the network, so it can
  // hang or throw exactly as the request can.
  it('counts the wait for a session, and a session that cannot be read', async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ status: 200, json: async () => ({ ok: true }) });
    vi.spyOn(supabase.auth, 'getSession').mockReturnValue(new Promise(() => {}));
    const answer = loadReplay({ id: 'night-1' });
    await vi.advanceTimersByTimeAsync(REPLAY_TIMEOUT_MS);
    await expect(answer).resolves.toEqual({ ok: false, error: 'unreachable' });

    supabase.auth.getSession.mockRejectedValue(new Error('storage blocked'));
    await expect(loadReplay({ id: 'night-1' })).resolves.toEqual({ ok: false, error: 'unreachable' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
