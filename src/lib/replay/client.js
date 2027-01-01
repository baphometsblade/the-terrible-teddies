import { supabase, supabaseAnonKey, supabaseUrl } from '../../utils/supabaseClient.js';
import { captureSentry } from '../sentry.js';
import { markNight } from './marks.js';

// Known save answers. Anything else is reported as 'server' so a share code,
// a nickname or a log never leaves the device in a telemetry event.
const SAVE_FAIL = new Set([
  'auth', 'bad', 'size', 'incompatible', 'deck', 'hash', 'slow', 'full',
  'missing', 'private', 'server', 'unreachable',
]);

function noteSaveFailure(answer) {
  const reason = SAVE_FAIL.has(answer?.error) ? answer.error : 'server';
  captureSentry(new Error(`replay-save ${reason}`), 'replay-save');
}

// How long the bar is given to answer. Past it the player is told it could not
// be reached rather than left on an empty table.
export const REPLAY_TIMEOUT_MS = 10_000;

// What only the player whose night it is can do. Without a session there is
// nobody to be.
const OWNER_OPS = new Set(['star', 'share', 'unshare']);

async function send(body, signal) {
  const { data } = await supabase.auth.getSession();
  const token = data?.session?.access_token;
  // replay_mine is granted to authenticated only. An anon bearer is a 401
  // from PostgREST, which is what a stats open before sign-in used to do.
  // A public tape (op open) still goes out with the anon key.
  if (body?.op === 'mine' && !token) return { ok: false, rows: [] };
  if (OWNER_OPS.has(body?.op) && !token) return { ok: false, error: 'auth' };
  const response = await fetch(`${supabaseUrl}/functions/v1/replay`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      apikey: supabaseAnonKey,
      authorization: `Bearer ${token || supabaseAnonKey}`,
    },
    body: JSON.stringify(body),
    signal,
  });
  const answer = await response.json().catch(() => null);
  // Every answer of the function's own says `ok`, yes or no. Anything else is
  // the platform talking (an expired token, a function that did not start), and
  // its words are not for the player.
  if (typeof answer?.ok === 'boolean') return answer;
  return { ok: false, error: response.status === 401 || response.status === 403 ? 'auth' : 'server' };
}

async function post(body) {
  const late = new AbortController();
  let timer;
  // The wait for the session counts too: an expired token is refreshed over the
  // network first, and that cannot be aborted, only given up on.
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => {
      late.abort();
      resolve({ ok: false, error: 'unreachable' });
    }, REPLAY_TIMEOUT_MS);
  });
  try {
    return await Promise.race([send(body, late.signal), deadline]);
  } catch {
    return { ok: false, error: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

export const saveReplay = async (log) => {
  const saved = await post({ op: 'save', log });
  // A signed-out practice hand has no account to keep the night on. That is
  // not a fault, and reporting it would fill the reporter with noise.
  if (!saved?.id && saved?.error !== 'auth') noteSaveFailure(saved);
  return saved;
};
export const loadReplay = ({ id, code } = {}) => post({ op: 'open', id: id || null, code: code || '' });
export const listReplays = () => post({ op: 'mine' });
export const feedReplays = () => post({ op: 'feed' });
export const replayForMatch = (matchId) => post({ op: 'for-match', matchId });

// What the bar took is told to the list the night is on (marks.js).
async function mark(id, body, marks) {
  const result = await post({ ...body, id });
  if (result.ok) markNight(id, marks);
  return result;
}

export const starReplay = (id, on) => mark(id, { op: 'star', on }, { starred: on });
export const shareReplay = (id, privacy) => mark(id, { op: 'share', privacy }, { privacy });
export const unshareReplay = (id) => mark(id, { op: 'unshare' }, { privacy: 'participants' });

let listener = null;

export function onReplayOpen(fn) {
  listener = fn;
  return () => { if (listener === fn) listener = null; };
}

export function openReplay(target) {
  listener?.(target);
}
