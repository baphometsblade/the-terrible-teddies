import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { supabase, putPlayerSaveKeepalive } from '@/utils/supabaseClient';
import { REST_TIMEOUT_MS, fetchWithDeadline } from './restDeadline';

// A server that takes every request and answers none, the way a browser's fetch
// behaves over one: it settles only when its signal says so, with the reason.
let asked;
const silent = (input, init) => new Promise((resolve, reject) => {
  const signal = init?.signal ?? null;
  asked.push({ url: String(input?.url ?? input), signal });
  const stop = () => reject(signal.reason);
  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop);
});

// What became of a promise so far: 'waiting', or its outcome.
const watch = (promise) => {
  const seen = { state: 'waiting' };
  promise.then(
    (value) => Object.assign(seen, { state: 'answered', value }),
    (error) => Object.assign(seen, { state: 'threw', error }),
  );
  return seen;
};

beforeEach(() => {
  asked = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('fetch', vi.fn(silent));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a database call nobody answers', () => {
  const signedOut = () => createClient('https://example.supabase.co', 'anon', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: fetchWithDeadline },
  });

  it.each([
    ['a read', () => signedOut().from('user_gems').select('gems')],
    ['a write', () => signedOut().rpc('delete_my_account')],
  ])('%s comes back as a failure after the deadline, asked once', async (_, call) => {
    const seen = watch(call());
    await vi.advanceTimersByTimeAsync(REST_TIMEOUT_MS - 1);
    expect(seen.state).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.state).toBe('answered');
    expect(seen.value).toMatchObject({ data: null, status: 0, error: { code: '', message: 'AbortError: The request timed out.' } });
    // postgrest-js repeats a read whose connection dropped, up to three times.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(1);
  });

  it("is what the game's own client does", async () => {
    const seen = watch(supabase.rpc('list_friends'));
    await vi.advanceTimersByTimeAsync(REST_TIMEOUT_MS);
    expect(asked[0].url).toMatch(/\/rest\/v1\/rpc\/list_friends$/);
    expect(seen).toMatchObject({ state: 'answered', value: { status: 0 } });
  });

  it('covers the save a hidden tab sends, which the next one waits for', async () => {
    const seen = watch(putPlayerSaveKeepalive({ coins: 1 }, 3, 'user-jwt'));
    await vi.advanceTimersByTimeAsync(REST_TIMEOUT_MS);
    expect(seen).toMatchObject({ state: 'answered', value: { data: null, status: 0 } });
  });

  it('covers an answer whose body stops half way', async () => {
    let signal;
    vi.stubGlobal('fetch', vi.fn(async (input, init) => {
      signal = init.signal;
      return new Response(new ReadableStream({
        start(stream) { signal.addEventListener('abort', () => stream.error(signal.reason)); },
      }), { status: 200 });
    }));
    const seen = watch(signedOut().rpc('export_my_data'));
    await vi.advanceTimersByTimeAsync(REST_TIMEOUT_MS - 1);
    expect(seen.state).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toMatchObject({ state: 'answered', value: { data: null, status: 0 } });
  });

  it('leaves an answer that came in time alone', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[{"gems":5}]', { status: 200 })));
    const { data, error } = await signedOut().from('user_gems').select('gems');
    expect({ data, error }).toEqual({ data: [{ gems: 5 }], error: null });
    await vi.advanceTimersByTimeAsync(REST_TIMEOUT_MS * 2);
  });

  it('passes on a connection that failed as it failed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(fetchWithDeadline('https://example.supabase.co/rest/v1/rpc/x', { method: 'POST' }))
      .rejects.toThrow('Failed to fetch');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the caller's own signal", () => {
  const URL_ = 'https://example.supabase.co/rest/v1/rpc/get_player_save';

  it('still ends the call, with its own reason, before the deadline', async () => {
    const mine = new AbortController();
    const seen = watch(fetchWithDeadline(URL_, { signal: mine.signal }));
    await vi.advanceTimersByTimeAsync(2000);
    mine.abort(new DOMException('Not wanted now.', 'AbortError'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toMatchObject({ state: 'threw', error: { message: 'Not wanted now.' } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('that was already up sends nothing that waits', async () => {
    const mine = new AbortController();
    mine.abort(new DOMException('Not wanted now.', 'AbortError'));
    await expect(fetchWithDeadline(URL_, { signal: mine.signal })).rejects.toThrow('Not wanted now.');
  });

  it('that never speaks does not take the deadline away', async () => {
    const seen = watch(fetchWithDeadline(URL_, { signal: new AbortController().signal }));
    await vi.advanceTimersByTimeAsync(REST_TIMEOUT_MS);
    expect(seen).toMatchObject({ state: 'threw', error: { name: 'AbortError', message: 'The request timed out.' } });
  });
});

describe('what the deadline is not for', () => {
  // BootScreen waits out auth-js's own retries of a refresh, a checkout has
  // twenty seconds of its own, and Realtime is a socket with a REST fallback.
  it.each([
    'https://example.supabase.co/auth/v1/token?grant_type=refresh_token',
    'https://example.supabase.co/auth/v1/token?grant_type=password',
    'https://example.supabase.co/auth/v1/user',
    'https://example.supabase.co/auth/v1/recover?redirect_to=https%3A%2F%2Fexample.com%2Frest%2Fv1%2Fx',
    'https://example.supabase.co/functions/v1/pvp-action',
    'https://example.supabase.co/realtime/v1/api/broadcast',
  ])('%s is handed to fetch untouched', async (url) => {
    const init = { method: 'POST' };
    const seen = watch(fetchWithDeadline(url, init));
    await vi.advanceTimersByTimeAsync(REST_TIMEOUT_MS * 4);
    expect(seen.state).toBe('waiting');
    expect(fetch).toHaveBeenCalledWith(url, init);
  });

  it('a sign-out does have it: the player is looking at the button', async () => {
    const seen = watch(fetchWithDeadline('https://example.supabase.co/auth/v1/logout?scope=local', { method: 'POST' }));
    await vi.advanceTimersByTimeAsync(REST_TIMEOUT_MS);
    expect(seen.state).toBe('threw');
  });
});
