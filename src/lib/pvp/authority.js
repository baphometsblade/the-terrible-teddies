// Move admission. The edge function calls this and then persists the result.
// It is the check for illegal moves, the wrong turn, a stale version, and a
// replay of an action id. The combat rules themselves stay in the engine.

import { applyIntent } from '../combat/engine.js';
import {
  HEARTBEAT_STALE_MS, MULLIGAN_MS, RECONNECT_GRACE_MS, TURN_MS,
} from './timing.js';

const OTHER = { a: 'b', b: 'a' };

/**
 * The most a stored intent may weigh, as the text Postgres prints for it. The
 * same number is the CHECK on pvp_actions.intent
 * (20261212120200_pvp_actions_intent_cap.sql), and authority.test.js fails if
 * the two differ.
 */
export const INTENT_STORE_MAX_BYTES = 2048;

const INTENT_KIND = /^[a-z]{1,16}$/;
// The engine mints `a-12` and a face hit is `face`: nothing a client can
// legitimately name needs more than this. Plain ASCII also keeps a stored
// intent's size in characters, whatever the database counts in bytes.
const INTENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const INTENT_ID_FIELDS = ['instanceId', 'attackerId', 'targetId'];
// A hand never holds more than ten cards, so no mulligan tosses more.
const TOSS_MAX = 10;

const absent = (value) => value === undefined || value === null;

// The engine reads Number(tauntId), so "3" and 3 are the same emote. Keep the number.
function tauntOf(value) {
  const n = typeof value === 'string' && /^\d{1,3}$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * The copy of an intent the server applies and stores, or null when what the
 * client sent is not a move of this game.
 *
 * The engine reads six things from an intent (type, instanceId, attackerId,
 * targetId, tauntId, toss) and a replay keeps the same six. The edge function
 * used to hand the client's own object to the engine and then to pvp_actions,
 * so an emote carrying a megabyte of padding was admitted and kept for good.
 * Now the object that is applied and written is built here, field by field,
 * and everything else is dropped. A field the engine reads that arrives in a
 * shape it cannot read refuses the whole intent rather than being guessed at.
 * Whether the move is legal is still the engine's call; this only decides what
 * may be kept.
 */
export function intentForStore(intent) {
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) return null;
  if (typeof intent.type !== 'string' || !INTENT_KIND.test(intent.type)) return null;
  const clean = { type: intent.type };
  for (const key of INTENT_ID_FIELDS) {
    const value = intent[key];
    if (absent(value)) continue;
    if (typeof value !== 'string' || !INTENT_ID.test(value)) return null;
    clean[key] = value;
  }
  if (!absent(intent.tauntId)) {
    const taunt = tauntOf(intent.tauntId);
    if (taunt === null) return null;
    clean.tauntId = taunt;
  }
  if (!absent(intent.toss)) {
    const { toss } = intent;
    if (!Array.isArray(toss) || toss.length > TOSS_MAX) return null;
    if (!toss.every((id) => typeof id === 'string' && INTENT_ID.test(id))) return null;
    clean.toss = [...toss];
  }
  return clean;
}

/**
 * @param {object} match status, state, deadline (ms), graceUsed, seen {a,b}, applied { [actionId]: true }
 * @param {object} action id, seat, turn, version, intent, server
 * @param {number} now epoch ms
 */
export function acceptAction(match, action, now, opts = {}) {
  const turnMs = opts.turnMs || TURN_MS;
  const graceMs = opts.graceMs || RECONNECT_GRACE_MS;
  const staleMs = opts.staleMs || HEARTBEAT_STALE_MS;
  const mulliganMs = opts.mulliganMs || MULLIGAN_MS;
  if (!action || !action.id) return { ok: false, error: 'illegal' };
  if (match.applied && match.applied[action.id]) {
    return { ok: true, idempotent: true, match };
  }
  if (!match.state || match.status !== 'active') return { ok: false, error: 'closed' };
  const seat = action.seat;
  if (seat !== 'a' && seat !== 'b') return { ok: false, error: 'illegal' };

  const swept = sweep(match, now, { graceMs, staleMs, turnMs, mulliganMs });
  if (swept.timedOut) {
    const applied = { ...match.applied, [action.id]: true };
    return { ok: true, timedOut: true, match: { ...swept.match, applied } };
  }
  const live = swept.match;
  if (action.version !== live.state.version) return { ok: false, error: 'stale' };
  const type = action.intent && action.intent.type;
  const offTurn = type === 'emote' || type === 'forfeit' || type === 'heartbeat' || type === 'mulligan';
  if (!offTurn && action.turn !== live.state.turnNumber) return { ok: false, error: 'out_of_turn' };
  if (type === 'heartbeat') {
    const seen = { ...live.seen, [seat]: now };
    return {
      ok: true,
      heartbeat: true,
      match: { ...live, seen, applied: { ...live.applied, [action.id]: true } },
    };
  }
  const result = applyIntent(live.state, {
    seat,
    intent: action.intent,
    server: !!action.server,
  });
  if (!result.ok) return { ok: false, error: result.error };
  const deadline = result.turnStarted
    ? now + turnMs
    : live.deadline;
  return {
    ok: true,
    over: result.over,
    match: {
      ...live,
      state: result.state,
      status: result.over ? 'finished' : 'active',
      deadline,
      applied: { ...live.applied, [action.id]: true },
      seen: { ...live.seen, [seat]: now },
    },
  };
}

/** Disconnect grace, then a lazy timeout if the clock has actually run out. */
export function sweep(match, now, opts = {}) {
  const graceMs = opts.graceMs || RECONNECT_GRACE_MS;
  const staleMs = opts.staleMs || HEARTBEAT_STALE_MS;
  const turnMs = opts.turnMs || TURN_MS;
  if (!match.state || match.status !== 'active' || match.state.phase === 'over') {
    return { match, timedOut: false };
  }
  let graceUsed = !!match.graceUsed;
  let deadline = match.deadline;
  const seat = match.state.phase === 'mulligan' ? null : match.state.turn;
  const away = seat && match.seen && (now - (match.seen[seat] || 0) > staleMs);
  if (away && !graceUsed && now < deadline) {
    graceUsed = true;
    deadline += graceMs;
  }
  const next = { ...match, graceUsed, deadline };
  if (now < deadline) return { match: next, timedOut: false };
  const actor = match.state.phase === 'mulligan' ? 'a' : match.state.turn;
  const result = applyIntent(match.state, {
    seat: actor,
    intent: { type: 'timeout' },
    server: true,
  });
  if (!result.ok) return { match: next, timedOut: false };
  const started = result.turnStarted;
  return {
    timedOut: true,
    match: {
      ...next,
      state: result.state,
      status: result.over ? 'finished' : 'active',
      deadline: started ? now + turnMs : deadline,
      reason: result.state.reason,
    },
  };
}

export function freshMatch(state, now, opts = {}) {
  const mulligan = state.phase === 'mulligan';
  const window = mulligan ? (opts.mulliganMs || MULLIGAN_MS) : (opts.turnMs || TURN_MS);
  return {
    status: 'active',
    state,
    deadline: now + window,
    graceUsed: false,
    seen: { a: now, b: now },
    applied: {},
  };
}

export function opponentOf(seat) {
  return OTHER[seat] || null;
}
