import { createClient } from '@supabase/supabase-js';
import { browserLocalStorage } from '@/lib/safeStorage';
import { parsePartyDoor } from '@/lib/partyDoor';
import { isTransportFailure, playerFacingError } from '@/lib/network';
import { REST_TIMEOUT_MS, fetchWithDeadline } from '@/lib/restDeadline';

// The current project. A deploy that sets the Vite variables uses those; a
// build that does not still talks to this project rather than a retired one.
const DEFAULT_SUPABASE_URL = 'https://wqdrbywcktxgytkyqcco.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndxZHJieXdja3R4Z3l0a3lxY2NvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM5NDk4ODEsImV4cCI6MjEwOTUyNTg4MX0.lAlqB-vxgoIlC3U2wl3T8f_M7Jf3Y7nAqTmCh2Aw8Zw';

export const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL;
export const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY;

// Whether the deploy is wired up. The app gates on this and shows a clear
// configuration screen — throwing here instead would crash the whole module
// graph at import time and white-screen the app before React can render.
export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

if (!import.meta.env.VITE_SUPABASE_URL || !import.meta.env.VITE_SUPABASE_ANON_KEY) {
  console.warn(
    'VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are not set; using the built-in project.'
  );
}

// GoTrue reads its session store while this module loads. The same private-mode
// throw that would kill the game save kills the client too, so it gets the
// storage that falls back to memory instead of throwing. Its requests go through
// a fetch that gives up on a database call nobody answers.
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: { storage: browserLocalStorage() },
  global: { fetch: fetchWithDeadline },
});

// Resolve whose account we are acting on.
//
// Every helper below used to open with `await supabase.auth.getUser()`. In
// supabase-js v2 that is a real, uncached network round-trip (GoTrueClient
// issues GET /auth/v1/user every call) — so a single login cost four
// sequential requests, two of which re-fetched a user object the caller was
// already holding. Callers that have the id (App has session.uid; the
// battle board has the store's ownerUserId) pass it and skip the trip
// entirely; callers that don't still work exactly as before.
const resolveUserId = async (userId) => {
  if (userId) return userId;
  const { data: { user } } = await supabase.auth.getUser();
  return user?.id ?? null;
};

export const fetchServerGemBalance = async (userId = null) => {
  const uid = await resolveUserId(userId);
  if (!uid) return null;
  return (await readServerGems(uid)).gems;
};

/**
 * The same balance as { ok, gems }: `gems` null with `ok` true is an account
 * with no purchase on its books, which is not the same as a read that failed.
 */
export const readServerGems = async (uid) => {
  const { data, error } = await supabase
    .from('user_gems')
    .select('gems')
    .eq('user_id', uid)
    .maybeSingle();

  if (error) {
    console.error('Error fetching gem balance:', error);
    return { ok: false, gems: null };
  }
  return { ok: true, gems: data?.gems ?? null };
};

export const ensurePlayerProfile = async (username = null, userId = null) => {
  const uid = await resolveUserId(userId);
  if (!uid) return null;

  const { error } = await supabase.rpc('upsert_player_profile', {
    p_username: username,
  });

  if (error) {
    console.error('Error creating player profile:', error);
    return null;
  }
  return true;
};

// Wear or clear the account's house title. The id must be one set_house_title
// allows; anything else is refused. `missing` means the migration is not
// applied yet, and the local save is the title until it is.
const titleRpcMissing = (error) =>
  ['PGRST202', 'PGRST205', '42883', '42P01'].includes(String(error?.code || ''));

export const setHouseTitle = async (titleId) => {
  const { data, error } = await supabase.rpc('set_house_title', {
    p_title: titleId || '',
  });
  if (error) {
    console.error('Error setting house title:', error);
    return { ok: false, missing: titleRpcMissing(error) };
  }
  return { ok: true, title: data || null };
};

// Record a permanent retention mark on the account. Offline, or before the
// migration is applied, the save still holds the claim.
export const claimRetentionMark = async (mark) => {
  const { data, error } = await supabase.rpc('claim_retention_mark', { p_mark: mark });
  if (error) {
    // PT403 is the server saying the mark was not earned. The save still
    // holds the local claim; this is not a failure to log.
    if (String(error?.code || '') !== 'PT403') {
      console.error('Error recording a retention mark:', error);
    }
    return { ok: false, missing: titleRpcMissing(error), earned: String(error?.code || '') !== 'PT403' };
  }
  return { ok: true, fresh: data === true };
};

// Tonight's door. A signed-out session or a closed season answers null: the
// door stays hidden and nothing is credited. So does a missing migration,
// since asking again a few seconds later cannot make the function exist.
// Anything else (a dropped connection, a server error, an expired token) is
// thrown, not answered as "no door": the caller keeps the door it already
// shows and asks again. Read as null, one blip hid tonight's button until
// Brisbane midnight or a reload.
const readPartyDoor = async (fn) => {
  const { data, error } = await supabase.rpc(fn);
  if (error) {
    if (titleRpcMissing(error)) return null;
    const failure = new Error(`Party door: ${error.message || 'no answer'}`);
    failure.code = String(error.code || '');
    throw failure;
  }
  return parsePartyDoor(data);
};

export const fetchPartyDoor = () => readPartyDoor('party_door_view');
export const claimPartyDoorRpc = () => readPartyDoor('claim_party_door');

// Set the player's public display name (the leaderboard reads players.username).
// The rules live in set_player_username: 2 to 20 characters, a small set of
// characters, and not a name that passes for the house. The answer has the
// shape the social client's calls have, because the caller has to tell three
// outcomes apart and a bare null told it none of them:
//   { ok: true, name }                     the server took it. `name` is its
//                                          own form, which the caller adopts.
//   { ok: false, message, refused: true }  a rule said no. `message` is the
//                                          server's own line ("That name is
//                                          spoken for"), as it wrote it.
//   { ok: false, message, refused: false } the name was never judged: no answer
//                                          (offline, no session, the call
//                                          threw) or an answer from the
//                                          server's plumbing and not its rules.
//                                          A caller that keeps the name on this
//                                          device may say only that it has not
//                                          arrived.
// It never throws, so a caller that applied the name first can always settle it.
const NAME_NOT_SAVED = 'Couldn’t save that name.';

// A code that says the server answered without ruling on the name: PostgREST's
// own layer (PGRST...: a function its schema cache lacks, a token it would not
// take, a database it could not reach), a permission or an object that is not
// there (42501, 42883, 42P01), and Postgres failing rather than judging
// (08 connection, 40 rolled back, 53 resources, 57 intervention, 58 system,
// XX internal). Any other code is a rule that said no: P0001 from the
// function's own RAISE EXCEPTION, a PT... code of ours, a constraint.
const NOT_A_RULING = /^(PGRST|42501$|42883$|42P01$|08|40|53|57|58|XX)/;

const nameRefused = (error) => {
  const code = String(error?.code || '');
  return code !== '' && !NOT_A_RULING.test(code) && !isTransportFailure(error);
};

export const setPlayerUsername = async (username, userId = null) => {
  try {
    const uid = await resolveUserId(userId);
    if (!uid) return { ok: false, message: NAME_NOT_SAVED, refused: false };

    const { data, error } = await supabase.rpc('set_player_username', {
      p_username: username,
    });
    if (error) {
      console.error('Error setting username:', error);
      return { ok: false, message: playerFacingError(error, NAME_NOT_SAVED, { writes: true }), refused: nameRefused(error) };
    }
    return { ok: true, name: typeof data === 'string' && data !== '' ? data : username };
  } catch (err) {
    console.error('Error setting username:', err);
    return { ok: false, message: playerFacingError(err, NAME_NOT_SAVED, { writes: true }), refused: false };
  }
};

// The account a battle or a level may be sent for: `userId` (the save's owner),
// if the device's session is that account's, else none. Neither call names an
// account, and the server writes to the one whose token the request carries.
// That can be someone else by now: a reset link opened for another account in
// another tab swaps the session under a battle, whose loss is booked on the
// save it was dealt from as the board goes, and then went to the server as the
// newcomer's. getSession() reads the stored session, and goes
// to the network only when its token is about to run out, which the call after
// it would have had to do anyway.
const resolveSender = async (userId) => {
  if (!userId) return resolveUserId(null);
  const { data } = await supabase.auth.getSession();
  return data?.session?.user?.id === userId ? userId : null;
};

export const syncBattleResult = async (won, damageDealt = 0, healingDone = 0, coinsEarned = 0, userId = null) => {
  const uid = await resolveSender(userId);
  if (!uid) return null;

  const { error } = await supabase.rpc('sync_battle_result', {
    p_won: won,
    p_damage_dealt: damageDealt,
    p_healing_done: healingDone,
    p_coins_earned: coinsEarned,
  });

  if (error) {
    console.error('Error syncing battle result:', error);
    return null;
  }
  return true;
};

export const syncPlayerLevel = async (level, xp, userId = null) => {
  const uid = await resolveSender(userId);
  if (!uid) return null;

  const { error } = await supabase.rpc('sync_player_level', {
    p_level: level,
    p_xp: xp,
  });

  if (error) {
    console.error('Error syncing player level:', error);
    return null;
  }
  return true;
};

// ---------------------------------------------------------------------------
// Cloud saves (supabase/migrations/20261023000000_cloud_saves_and_rank.sql).
// These hand back supabase-js's own { data, error, status } untouched:
// src/lib/cloudSave.js decides what a 404, a 413 or a dropped connection
// means, and is tested on exactly these shapes.
// ---------------------------------------------------------------------------

// The answer for a call made with no session to make it with: an ordinary
// failure, retried with back-off like a dropped connection.
export const NO_SESSION = { data: null, error: { code: 'NO_SESSION', message: 'No session to send with' }, status: 0 };

const callRpc = async (fn, args = {}) => {
  // A request that never answers would hold the cloud save's queue forever. Its
  // own deadline beside the client's, because this one counts the session read.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REST_TIMEOUT_MS);
  try {
    // With the user's own token, or not at all. Once a token has expired and
    // its refresh has failed, auth-js holds that failure for a minute and
    // getSession() reads no session; supabase-js then sends the anon key as
    // the bearer, the migration refuses anon (insufficient_privilege), and
    // that refusal turned the cloud save off for the rest of the session,
    // with Settings saying "Saved on this device only". A phone unlocked
    // after an hour on a weak signal is enough. The header is set here, so
    // the token checked is the token sent (fetchWithAuth keeps it).
    const { data: { session } = {} } = await supabase.auth.getSession();
    const token = session?.access_token;
    if (!token) return NO_SESSION;
    const { data, error, status } = await supabase.rpc(fn, args)
      .setHeader('Authorization', `Bearer ${token}`)
      .abortSignal(controller.signal);
    return { data, error, status };
  } catch (err) {
    // supabase-js resolves network failures as an error with status 0; this
    // catches anything that throws instead, and is told apart the same way.
    return { data: null, error: { message: String(err?.message || err), code: '' }, status: 0 };
  } finally {
    clearTimeout(timer);
  }
};

export const getPlayerSave = () => callRpc('get_player_save');

export const putPlayerSave = (save, baseRev) =>
  callRpc('put_player_save', { p_save: save, p_base_rev: baseRev });

// The same write as a keepalive fetch, for when the page is going away (the
// tab hidden, or pagehide): the browser completes a keepalive request after
// the page has gone, and supabase-js's fetch does not ask for one. It takes
// the access token in hand because a page that is unloading has no time to
// await a session read. Browsers cap keepalive bodies at 64 KiB, so a larger
// save goes as an ordinary request, which may not finish.
const REST_URL = `${supabaseUrl.replace(/\/+$/, '')}/rest/v1`;
const KEEPALIVE_MAX_BYTES = 60_000;

export const putPlayerSaveKeepalive = async (save, baseRev, accessToken) => {
  const body = JSON.stringify({ p_save: save, p_base_rev: baseRev });
  try {
    // With the deadline: the tab may only be hidden, and the cloud save's next
    // send waits for this answer.
    const res = await fetchWithDeadline(`${REST_URL}/rpc/put_player_save`, {
      method: 'POST',
      keepalive: body.length <= KEEPALIVE_MAX_BYTES,
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return { data: null, error: { message: json?.message || res.statusText, code: json?.code || '' }, status: res.status };
    }
    return { data: json, error: null, status: res.status };
  } catch (err) {
    return { data: null, error: { message: String(err?.message || err), code: '' }, status: 0 };
  }
};

export const fetchPlayerProfile = async (userId = null) => {
  const uid = await resolveUserId(userId);
  if (!uid) return null;

  const { data, error } = await supabase
    .from('players')
    .select('*')
    .eq('user_id', uid)
    .maybeSingle();

  if (error) {
    console.error('Error fetching player profile:', error);
    return null;
  }
  return data;
};
