// What a seat is shown: the engine's projection for that seat, plus the room
// around it (who has gone quiet, both ratings, what the ladder paid). The edge
// function writes one of these per player at every commit, and it is plain
// data in, plain data out so that the cases that broke it can be tested
// without a database.
//
// `ctx` is { matchId, kind, night, deadline, now, players, deltas } where
// `players` are { user_id, seat, rating, last_seen } rows and may hold fewer
// than two: an account that is deleted mid-match takes its seat with it.

import { projectFor } from '../combat/engine.js';
import { HEARTBEAT_STALE_MS } from './timing.js';

function away(lastSeen, now) {
  if (!lastSeen) return true;
  return now - new Date(lastSeen).getTime() > HEARTBEAT_STALE_MS;
}

function yourDelta(seat, ctx) {
  const settled = ctx.deltas;
  if (!settled) return null;
  const me = ctx.players.find((p) => p.seat === seat);
  if (!me) return null;
  if (settled.winner_id === me.user_id) return settled.winner_delta;
  if (settled.loser_id === me.user_id) return settled.loser_delta;
  return null;
}

/** The view for one seat. A seat or an opponent with no player behind it reads as present and unrated. */
export function decorate(state, seat, ctx) {
  const view = projectFor(state, seat);
  const foe = seat === 'a' ? 'b' : 'a';
  const me = ctx.players.find((p) => p.seat === seat);
  const them = ctx.players.find((p) => p.seat === foe);
  const now = ctx.now;
  return {
    ...view,
    matchId: ctx.matchId,
    kind: ctx.kind,
    night: ctx.night,
    deadline: ctx.deadline,
    servedAt: now,
    selfAway: me ? away(me.last_seen, now) : false,
    opponentAway: them ? away(them.last_seen, now) : false,
    yourRating: me?.rating ?? null,
    opponentRating: them?.rating ?? null,
    deltas: ctx.deltas || null,
    yourDelta: yourDelta(seat, ctx),
  };
}

/**
 * The rows pvp_commit and pvp_open_* write, one per seat that still has a
 * player. A row for a seat nobody sits in cannot be written (pvp_views.user_id
 * is a foreign key to the account) and building one used to throw, which made
 * every commit on a match whose other player had been deleted fail.
 */
export function viewRows(state, ctx) {
  return ['a', 'b'].flatMap((seat) => {
    const player = ctx.players.find((p) => p.seat === seat);
    return player ? [{ user_id: player.user_id, payload: decorate(state, seat, ctx) }] : [];
  });
}
