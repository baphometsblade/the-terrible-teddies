// The Pub Brawl door. Intents only. The view comes back from the edge function,
// and Realtime pushes the same projected row. A poll covers a dropped socket.
// This module is lazy (PubBrawl only) and is one of the importers vite
// resolves to the real @supabase/realtime-js.

import { RealtimeClient } from '@supabase/realtime-js';
import { supabase, supabaseAnonKey, supabaseUrl } from '../../utils/supabaseClient.js';
import {
  GIVE_UP_MS, LIVE_POLL_MS, POLL_MS, QUEUE_LIVE_POLL_MS, QUEUE_POLL_MS, pollDelay,
} from './timing.js';

export {
  GIVE_UP_MS, LIVE_POLL_MS, POLL_MS, QUEUE_LIVE_POLL_MS, QUEUE_POLL_MS, pollDelay,
};

const unreachable = () => ({ ok: false, error: 'unreachable' });

// The token the last request went out with, for the one request that cannot
// wait to be told (leaveOnTheWayOut).
let lastToken = '';

const request = (name, body, options) => fetch(`${supabaseUrl}/functions/v1/${name}`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    apikey: supabaseAnonKey,
    authorization: `Bearer ${lastToken}`,
  },
  body: JSON.stringify(body || {}),
  ...options,
});

async function answerTo(name, body, signal) {
  const { data, error } = await supabase.auth.getSession();
  lastToken = data.session?.access_token || '';
  if (!lastToken) {
    // Still signed in: the session ran out, and the line was too bad to renew it.
    return error?.name === 'AuthRetryableFetchError' ? unreachable() : { ok: false, error: 'auth' };
  }
  // The caller has been told by now that nothing went, so nothing does.
  if (signal.aborted) return unreachable();
  const response = await request(name, body, { signal });
  const payload = await response.json().catch(() => null);
  if (typeof payload?.ok === 'boolean') return payload;
  // Every function says `ok`. What does not is the platform in front of them,
  // turning a session away or with no function to hand the request to, and its
  // words are for whoever runs the place.
  return { ok: false, error: response.status === 401 || response.status === 403 ? 'auth' : 'server' };
}

/**
 * Ask one of the pub's functions. Always answers, and never throws: a request
 * that hangs (a phone changing networks does it) is dropped after GIVE_UP_MS,
 * because whoever asked waits for the answer before asking again.
 */
export async function pvpPost(name, body) {
  const gone = new AbortController();
  let clock;
  const givenUp = new Promise((resolve) => {
    clock = setTimeout(() => {
      resolve(unreachable());
      gone.abort();
    }, GIVE_UP_MS);
  });
  try {
    return await Promise.race([answerTo(name, body, gone.signal), givenUp]);
  } catch {
    return unreachable();
  } finally {
    clearTimeout(clock);
  }
}

/**
 * Give the stool up as the page goes. A page that is unloading has no time to
 * read a session, and keepalive lets the browser finish the request after it;
 * nobody is left to hear the answer. The bar lets go of a stool that is still
 * waiting and of nothing else (pvp_leave_queue), so one that arrives after a
 * rival has sat down costs nobody a match.
 */
export function leaveOnTheWayOut() {
  if (!lastToken) return;
  try {
    request('pvp-queue', { op: 'leave' }, { keepalive: true }).catch(() => {});
  } catch { /* the stool goes when nobody has been heard from for a while */ }
}

/** UUID that iOS 15 can build. randomUUID arrived in 15.4. */
export function newActionId() {
  const cryptoRef = globalThis.crypto;
  if (cryptoRef && typeof cryptoRef.randomUUID === 'function') return cryptoRef.randomUUID();
  const bytes = new Uint8Array(16);
  cryptoRef.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const realtimeUrl = (base) => {
  const url = new URL('realtime/v1', base);
  url.protocol = url.protocol.replace('http', 'ws');
  return url.href;
};

/**
 * Push this player's projected view over Realtime. The entry client keeps the
 * Realtime stub (see vite.config.js), so Pub Brawl opens its own socket, the
 * same way presence and the push runtime do. The poll in PubBrawl covers a
 * socket that never opens. `onLive(true)` once the channel is subscribed and
 * `onLive(false)` if it drops, so the poll can back off and come back.
 * Returns a stop function.
 */
export function watchViews(userId, onPayload, onLive) {
  if (!userId) return () => {};
  let stopped = false;
  let client = null;
  let authSub = null;
  let retry = null;
  let attempt = 0;
  let gen = 0;
  const drop = () => {
    try { authSub?.unsubscribe(); } catch { /* already gone */ }
    try { client?.disconnect(); } catch { /* socket already gone */ }
    client = null;
    authSub = null;
  };
  const stop = () => {
    stopped = true;
    clearTimeout(retry);
    retry = null;
    drop();
  };
  const later = () => {
    if (stopped || retry) return;
    const wait = Math.min(8_000, 500 * (2 ** attempt));
    attempt += 1;
    retry = setTimeout(() => {
      retry = null;
      run().catch(() => later());
    }, wait);
  };
  const run = async () => {
    if (stopped) return;
    const mine = ++gen;
    drop();
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (stopped || mine !== gen) return;
    if (!token) {
      if (onLive) onLive(false);
      later();
      return;
    }
    client = new RealtimeClient(realtimeUrl(supabaseUrl), {
      params: { apikey: supabaseAnonKey },
    });
    await client.setAuth(token);
    if (stopped || mine !== gen) {
      if (stopped) stop();
      return;
    }
    // A long night outlives the hour a session token lasts.
    const watched = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.access_token && client) client.setAuth(session.access_token).catch(() => {});
    });
    authSub = watched?.data?.subscription || null;
    client.channel(`pvp-${userId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'pvp_views',
        filter: `user_id=eq.${userId}`,
      }, (payload) => {
        const next = payload?.new?.payload;
        if (next) onPayload(next);
      })
      .subscribe((status) => {
        if (stopped || mine !== gen) return;
        const up = status === 'SUBSCRIBED';
        if (onLive) onLive(up);
        if (up) attempt = 0;
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') later();
      });
  };
  run().catch(() => later());
  return stop;
}
