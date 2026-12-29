// The deadline on the calls the game makes to its database.
//
// A browser may keep a request that nobody answers open for minutes, and a
// screen that waits on one (a board, a pal list, the account file, "Deleting…")
// stands there as long. Supabase stops a player's own statement after eight
// seconds, so a call still out at fifteen has been lost and is not slow.

export const REST_TIMEOUT_MS = 15_000;

// The database's REST calls, and a sign-out, whose player is looking at
// "Signing out…": auth-js ends the session on this device whatever became of
// the call. Everything else keeps the time it takes: a token refresh is
// auth-js's to retry, which BootScreen waits for, an edge function has its
// caller's own deadline, and Realtime is a socket.
const CAPPED = /\/(?:rest\/v1\/.*|auth\/v1\/logout)$/;

const pathOf = (input) => String(input?.url ?? input).split(/[?#]/)[0];

// An AbortError on purpose: postgrest-js asks again by itself when a read's
// connection drops, and this one has had its time.
const timedOutError = () => new DOMException('The request timed out.', 'AbortError');

/**
 * `fetch` for supabase-js, which sends every kind of request through the one it
 * is given. A capped call rejects REST_TIMEOUT_MS after it was made, or as soon
 * as the caller's own signal says so.
 * @param {RequestInfo | URL} input
 * @param {RequestInit} [init]
 */
export async function fetchWithDeadline(input, init) {
  if (!CAPPED.test(pathOf(input))) return fetch(input, init);
  const controller = new AbortController();
  const own = init?.signal;
  const giveUp = () => controller.abort(own.reason);
  if (own?.aborted) giveUp();
  else own?.addEventListener('abort', giveUp, { once: true });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    controller.abort(timedOutError());
  }, REST_TIMEOUT_MS);
  try {
    // Both stay armed once the headers are in, because a body can stall as
    // well. Aborting an answer that has been read does nothing.
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    clearTimeout(timer);
    own?.removeEventListener('abort', giveUp);
    // Safari before 15.4 drops the reason it is given.
    throw late ? timedOutError() : error;
  }
}
