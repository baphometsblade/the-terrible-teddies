import { supabase, supabaseAnonKey, supabaseUrl } from '../../utils/supabaseClient.js';
import { captureSentry } from '../sentry.js';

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

async function post(body) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  // replay_mine is granted to authenticated only. An anon bearer is a 401
  // from PostgREST, which is what a stats open before sign-in used to do.
  // A public tape (op open) still goes out with the anon key.
  if (body?.op === 'mine' && !token) return { ok: false, rows: [] };
  try {
    const response = await fetch(`${supabaseUrl}/functions/v1/replay`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: supabaseAnonKey,
        authorization: `Bearer ${token || supabaseAnonKey}`,
      },
      body: JSON.stringify(body),
    });
    return await response.json().catch(() => ({ ok: false, error: 'server' }));
  } catch {
    return { ok: false, error: 'unreachable' };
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
export const starReplay = (id, on) => post({ op: 'star', id, on });
export const shareReplay = (id, privacy) => post({ op: 'share', id, privacy });
export const unshareReplay = (id) => post({ op: 'unshare', id });

let listener = null;

export function onReplayOpen(fn) {
  listener = fn;
  return () => { if (listener === fn) listener = null; };
}

export function openReplay(target) {
  listener?.(target);
}
