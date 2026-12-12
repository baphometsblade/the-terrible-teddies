import { describe, expect, it } from 'vitest';
import { createMatch } from '../combat/engine.js';
import { HEARTBEAT_STALE_MS } from './timing.js';
import { decorate, viewRows } from './views.js';

const bear = (id) => ({
  id, name: `B${id}`, attack: 2, defense: 2, type: 'action', cost: 1, ability: 'none',
});
const deck = (id) => Array.from({ length: 10 }, () => bear(id));

const NOW = Date.parse('2026-12-12T10:00:00Z');
const fresh = new Date(NOW - 1000).toISOString();

const ADA = { user_id: 'ada-id', seat: 'a', rating: 1010, last_seen: fresh };
const BEA = { user_id: 'bea-id', seat: 'b', rating: 990, last_seen: fresh };

const state = createMatch({
  seed: 4, deckA: deck(1), deckB: deck(2), nameA: 'Ada', nameB: 'Bea', first: 'a',
});

const ctxFor = (players, extra = {}) => ({
  matchId: 'match-1', kind: 'friend', night: null, deadline: '2026-12-12T10:01:30Z', now: NOW, players, deltas: null, ...extra,
});

describe('the views written at every commit', () => {
  it('writes one row per player, each seen from their own seat', () => {
    const rows = viewRows(state, ctxFor([ADA, BEA]));
    expect(rows.map((row) => row.user_id)).toEqual(['ada-id', 'bea-id']);
    expect(rows.map((row) => row.payload.you)).toEqual(['a', 'b']);
    expect(rows[0].payload.yourRating).toBe(1010);
    expect(rows[0].payload.opponentRating).toBe(990);
    expect(rows[1].payload.yourRating).toBe(990);
  });

  it('writes a row only for the seat that still has a player', () => {
    // An account deleted mid-match takes its seat with it. The row for that
    // seat cannot be written (its user_id is a foreign key to the account), and
    // building it used to throw, which failed every move, forfeit and timeout
    // on the match.
    const onlyBea = viewRows(state, ctxFor([BEA]));
    expect(onlyBea.map((row) => row.user_id)).toEqual(['bea-id']);
    expect(onlyBea[0].payload.you).toBe('b');
    const onlyAda = viewRows(state, ctxFor([ADA]));
    expect(onlyAda.map((row) => row.user_id)).toEqual(['ada-id']);
    expect(onlyAda[0].payload.you).toBe('a');
  });

  it('writes nothing for a match nobody is left in', () => {
    expect(viewRows(state, ctxFor([]))).toEqual([]);
  });

  it('shows the seat that is left an absent opponent as present and unrated', () => {
    const view = decorate(state, 'b', ctxFor([BEA]));
    expect(view.selfAway).toBe(false);
    expect(view.opponentAway).toBe(false);
    expect(view.yourRating).toBe(990);
    expect(view.opponentRating).toBeNull();
    expect(view.yourDelta).toBeNull();
  });

  it('marks a player who has gone quiet as away, and only after the stale window', () => {
    const quiet = { ...ADA, last_seen: new Date(NOW - HEARTBEAT_STALE_MS - 1).toISOString() };
    const edge = { ...ADA, last_seen: new Date(NOW - HEARTBEAT_STALE_MS).toISOString() };
    expect(decorate(state, 'b', ctxFor([quiet, BEA])).opponentAway).toBe(true);
    expect(decorate(state, 'b', ctxFor([edge, BEA])).opponentAway).toBe(false);
    expect(decorate(state, 'a', ctxFor([{ ...ADA, last_seen: null }, BEA])).selfAway).toBe(true);
  });

  it('tells each player what the ladder paid them, and nobody else a number', () => {
    const settled = {
      ok: true, winner_id: 'bea-id', loser_id: 'ada-id', winner_delta: 12, loser_delta: -12,
    };
    const players = [ADA, BEA];
    expect(decorate(state, 'a', ctxFor(players, { deltas: settled })).yourDelta).toBe(-12);
    expect(decorate(state, 'b', ctxFor(players, { deltas: settled })).yourDelta).toBe(12);
    // A result whose loser was scrubbed when their account went names no one.
    const scrubbed = { ...settled, loser_id: null };
    expect(decorate(state, 'a', ctxFor(players, { deltas: scrubbed })).yourDelta).toBeNull();
    expect(decorate(state, 'b', ctxFor(players, { deltas: scrubbed })).yourDelta).toBe(12);
  });
});
