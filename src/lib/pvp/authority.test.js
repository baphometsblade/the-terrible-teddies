import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMatch, replay, stateHash } from '../combat/engine.js';
import {
  INTENT_STORE_MAX_BYTES, acceptAction, freshMatch, intentForStore,
} from './authority.js';
import { ratingWindow, ratingsMatch } from './timing.js';

const bear = (id) => ({
  id, name: `B${id}`, attack: 2, defense: 2, type: 'action', cost: 1, ability: 'none',
});
const deck = (id) => Array.from({ length: 10 }, () => bear(id));

function started(now = 1_000_000) {
  const state = createMatch({
    seed: 4, deckA: deck(1), deckB: deck(2), nameA: 'Ada', nameB: 'Bea', first: 'a',
  });
  let match = freshMatch(state, now);
  const a = acceptAction(match, {
    id: 'mull-a', seat: 'a', turn: 0, version: state.version, intent: { type: 'mulligan', toss: [] },
  }, now);
  match = a.match;
  const b = acceptAction(match, {
    id: 'mull-b', seat: 'b', turn: 0, version: match.state.version, intent: { type: 'mulligan', toss: [] },
  }, now);
  return b.match;
}

describe('pub brawl admission', () => {
  it('widens the matchmaking window and then stops', () => {
    expect(ratingWindow(0)).toBe(50);
    expect(ratingWindow(4999)).toBe(50);
    expect(ratingWindow(5000)).toBe(100);
    expect(ratingWindow(20_000)).toBe(250);
    expect(ratingWindow(10_000_000)).toBe(400);
    expect(ratingsMatch(1000, 1240, 20_000)).toBe(true);
    expect(ratingsMatch(1000, 1260, 20_000)).toBe(false);
  });

  it('rejects an illegal move and an out-of-turn move without moving the version', () => {
    const now = 5_000;
    const match = started(now);
    const version = match.state.version;
    const hash = stateHash(match.state);
    const illegal = acceptAction(match, {
      id: 'nope', seat: 'a', turn: match.state.turnNumber, version,
      intent: { type: 'attack', attackerId: 'missing', targetId: 'face' },
    }, now);
    expect(illegal.ok).toBe(false);
    expect(illegal.error).toBe('bad_card');
    const late = acceptAction(match, {
      id: 'not-you', seat: 'b', turn: match.state.turnNumber, version,
      intent: { type: 'end' },
    }, now);
    expect(late.ok).toBe(false);
    expect(late.error).toBe('out_of_turn');
    expect(stateHash(match.state)).toBe(hash);
  });

  it('treats a repeated action id as the same move', () => {
    const now = 5_000;
    const match = started(now);
    const action = {
      id: 'end-1', seat: 'a', turn: match.state.turnNumber, version: match.state.version,
      intent: { type: 'end' },
    };
    const first = acceptAction(match, action, now);
    expect(first.ok).toBe(true);
    const again = acceptAction(first.match, action, now + 10);
    expect(again.ok).toBe(true);
    expect(again.idempotent).toBe(true);
    expect(again.match.state.version).toBe(first.match.state.version);
    expect(stateHash(again.match.state)).toBe(stateHash(first.match.state));
  });

  it('rejects a stale version and still replays the stored actions onto the same hash', () => {
    const now = 5_000;
    const match = started(now);
    const stale = acceptAction(match, {
      id: 'old', seat: 'a', turn: match.state.turnNumber, version: match.state.version - 1,
      intent: { type: 'end' },
    }, now);
    expect(stale.ok).toBe(false);
    expect(stale.error).toBe('stale');
    const ended = acceptAction(match, {
      id: 'end-1', seat: 'a', turn: match.state.turnNumber, version: match.state.version,
      intent: { type: 'end' },
    }, now);
    const setup = {
      seed: 4, deckA: deck(1), deckB: deck(2), nameA: 'Ada', nameB: 'Bea', first: 'a',
    };
    const played = replay(setup, [
      { seat: 'a', intent: { type: 'mulligan', toss: [] } },
      { seat: 'b', intent: { type: 'mulligan', toss: [] } },
      { seat: 'a', intent: { type: 'end' } },
    ]);
    expect(played.ok).toBe(true);
    expect(played.hash).toBe(stateHash(ended.match.state));
  });

  it('ends a silent turn on the server clock and extends it once when they drop', () => {
    const now = 10_000;
    const match = started(now);
    const early = acceptAction(match, {
      id: 'hb', seat: 'a', turn: match.state.turnNumber, version: match.state.version,
      intent: { type: 'heartbeat' },
    }, now + 1000);
    expect(early.ok).toBe(true);
    expect(early.match.state.phase).toBe('main');
    const dropped = { ...match, seen: { a: now - 30_000, b: now } };
    const held = acceptAction(dropped, {
      id: 'hb2', seat: 'b', turn: match.state.turnNumber, version: match.state.version,
      intent: { type: 'heartbeat' },
    }, now + 1000);
    expect(held.ok).toBe(true);
    expect(held.match.graceUsed).toBe(true);
    expect(held.match.deadline).toBeGreaterThan(match.deadline);
    const clock = match.deadline + 1;
    const burned = acceptAction(match, {
      id: 'late', seat: 'a', turn: match.state.turnNumber, version: match.state.version,
      intent: { type: 'end' },
    }, clock);
    expect(burned.ok).toBe(true);
    expect(burned.timedOut).toBe(true);
    expect(burned.match.state.reason).toBe('timeout');
    expect(burned.match.state.winner).toBe('b');
  });
});

describe('what the server keeps of a move', () => {
  it('copies the six fields the engine reads and nothing else', () => {
    // JSON.parse makes __proto__ an own property, which an object literal cannot.
    const padded = JSON.parse(
      `{"type":"emote","tauntId":3,"pad":"${'x'.repeat(1_000_000)}","nested":{"deep":["${'y'.repeat(50_000)}"]},"__proto__":{"admin":true}}`,
    );
    const kept = intentForStore(padded);
    expect(kept).toEqual({ type: 'emote', tauntId: 3 });
    expect(Object.keys(kept)).toEqual(['type', 'tauntId']);
    expect(Object.getPrototypeOf(kept)).toBe(Object.prototype);
    expect(JSON.stringify(kept).length).toBeLessThan(200);
  });

  it('keeps every field of every move the board sends', () => {
    const sent = [
      { type: 'mulligan', toss: [] },
      { type: 'mulligan', toss: ['a-2', 'a-4'] },
      { type: 'play', instanceId: 'a-7' },
      { type: 'attack', attackerId: 'a-3', targetId: 'b-9' },
      { type: 'attack', attackerId: 'a-3', targetId: 'face' },
      { type: 'end' },
      { type: 'rally' },
      { type: 'forfeit' },
      { type: 'heartbeat' },
      { type: 'emote', tauntId: 8 },
    ];
    for (const intent of sent) expect(intentForStore(intent)).toEqual(intent);
  });

  it('reads a taunt the way the engine does, as a number', () => {
    expect(intentForStore({ type: 'emote', tauntId: '3' })).toEqual({ type: 'emote', tauntId: 3 });
    for (const tauntId of [1.5, 'three', '1e2', {}, [], true, Number.NaN, Infinity]) {
      expect(intentForStore({ type: 'emote', tauntId })).toBeNull();
    }
  });

  it('treats a null or missing field as missing', () => {
    expect(intentForStore({
      type: 'end', instanceId: null, attackerId: undefined, targetId: null, tauntId: null, toss: null,
    })).toEqual({ type: 'end' });
  });

  it('refuses what is not a move of this game', () => {
    const refused = [
      null, undefined, 'end', 5, true, [], [{ type: 'end' }], {}, { type: 5 }, { type: '' },
      { type: 'x'.repeat(5000) }, { type: 'End' }, { type: 'heart beat' }, { type: 'x'.repeat(17) },
      { type: 'play', instanceId: 'x'.repeat(5000) },
      { type: 'play', instanceId: 'a'.repeat(65) },
      { type: 'play', instanceId: { id: 'a-1' } },
      { type: 'play', instanceId: 7 },
      { type: 'attack', attackerId: 'a-1', targetId: 'face; drop table' },
      { type: 'mulligan', toss: Array.from({ length: 11 }, (_, i) => `a-${i}`) },
      { type: 'mulligan', toss: 'a-1' },
      { type: 'mulligan', toss: [1, 2] },
      { type: 'mulligan', toss: ['x'.repeat(65)] },
    ];
    for (const intent of refused) expect(intentForStore(intent)).toBeNull();
    // And the edges of what is allowed are allowed.
    expect(intentForStore({ type: 'x'.repeat(16) })).not.toBeNull();
    expect(intentForStore({ type: 'play', instanceId: 'a'.repeat(64) })).not.toBeNull();
    expect(intentForStore({ type: 'mulligan', toss: Array.from({ length: 10 }, (_, i) => `a-${i}`) })).not.toBeNull();
  });

  it('never builds anything the database would refuse', () => {
    const worst = intentForStore({
      type: 'x'.repeat(16),
      instanceId: 'i'.repeat(64),
      attackerId: 'a'.repeat(64),
      targetId: 't'.repeat(64),
      tauntId: Number.MAX_SAFE_INTEGER,
      toss: Array.from({ length: 10 }, () => 'z'.repeat(64)),
    });
    expect(worst).not.toBeNull();
    // Postgres prints jsonb with a space after every colon and comma.
    const printed = JSON.stringify(worst).replace(/([,:])/g, '$1 ');
    expect(Buffer.byteLength(printed)).toBeLessThan(INTENT_STORE_MAX_BYTES);
  });

  it('is the cap the migration puts on pvp_actions', () => {
    const dir = resolve(process.cwd(), 'supabase/migrations');
    const file = readdirSync(dir).find((name) => name.endsWith('_pvp_actions_intent_cap.sql'));
    expect(file).toBeTruthy();
    const sql = readFileSync(resolve(dir, file), 'utf8');
    const cap = /octet_length\(intent::text\)\s*<=\s*(\d+)/.exec(sql);
    expect(Number(cap?.[1])).toBe(INTENT_STORE_MAX_BYTES);
  });

  it('admits a padded move exactly as it admits the move without the padding', () => {
    const now = 5_000;
    const match = started(now);
    const turn = match.state.turnNumber;
    const { version } = match.state;
    const pad = 'x'.repeat(100_000);
    const hand = match.state.seats.a.hand.map((card) => card.instanceId);

    const cases = [
      { seat: 'b', intent: { type: 'emote', tauntId: 3, pad } },
      { seat: 'a', intent: { type: 'play', instanceId: hand[0], pad } },
      { seat: 'a', intent: { type: 'end', pad } },
    ];
    for (const [i, { seat, intent }] of cases.entries()) {
      const action = { id: `pad-${i}`, seat, turn, version };
      const raw = acceptAction(match, { ...action, intent }, now);
      const kept = acceptAction(match, { ...action, intent: intentForStore(intent) }, now);
      expect(raw.ok, `${intent.type} as sent`).toBe(true);
      expect(kept.ok, `${intent.type} as kept`).toBe(true);
      expect(stateHash(kept.match.state)).toBe(stateHash(raw.match.state));
    }
  });

  it('throws back the same cards from a mulligan whatever else the request carried', () => {
    const state = createMatch({
      seed: 4, deckA: deck(1), deckB: deck(2), nameA: 'Ada', nameB: 'Bea', first: 'a',
    });
    const match = freshMatch(state, 5_000);
    const intent = { type: 'mulligan', toss: [state.seats.a.hand[0].instanceId], pad: 'z'.repeat(100_000) };
    const action = {
      id: 'mull', seat: 'a', turn: 0, version: state.version,
    };
    const raw = acceptAction(match, { ...action, intent }, 5_000);
    const kept = acceptAction(match, { ...action, intent: intentForStore(intent) }, 5_000);
    expect(kept.ok).toBe(true);
    expect(stateHash(kept.match.state)).toBe(stateHash(raw.match.state));
  });
});
