import { readFileSync, readdirSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { cardsFor } from '../../../src/lib/pvp/decks.js';
import { COMBAT_CATALOG } from '../../../src/lib/combat/catalog.js';
import { OPPONENT_GOONS } from '../../../src/data/opponentRoster.js';
import { HOUSE_ENGINE_VERSION } from '../../../src/lib/houseEngine.js';
import { REPLAY_BYTE_BUDGET, logBytes, logProblem, packHouseLog, packLog, playLog } from '../../../src/lib/replay/codec.js';
import { beginBoardTape, noteBoard, packBoardTape, seeBoard, takeBoardTape } from '../../../src/lib/replay/boardTape.js';
import { safeName } from '../../../src/lib/social/ladder.js';
import {
  THROTTLE_MISSING_LINE, answerSave, asError, isMissingFunction, isPlainObject, privacyArg,
} from './guards.js';

const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const rules = { id: 'standard', hp: 0, energy: 0, damage: 0 };

// The shortest real game: both seats keep their hands, and packLog plays it
// through the engine to take the hash a walk must arrive at.
function goodLog() {
  const deckA = cardsFor(ids);
  const deckB = cardsFor(ids);
  const actions = [
    { seat: 'a', intent: { type: 'mulligan', toss: [] } },
    { seat: 'b', intent: { type: 'mulligan', toss: [] } },
  ];
  return packLog({ seed: 9, deckA, deckB, rules, names: ['Ada', 'Bea'], kind: 'pvp', actions });
}

// The three things answerSave is handed, each a spy, so a test can say what
// was and was not asked and in what order.
function harness(over = {}) {
  const calls = [];
  const throttle = vi.fn(async () => { calls.push('throttle'); return true; });
  const put = vi.fn(async () => { calls.push('put'); return { ok: true, id: 'row-1' }; });
  const walk = vi.fn((log) => { calls.push('walk'); return playLog(log); });
  const report = vi.fn();
  return { calls, throttle, put, walk, report, ...over };
}

describe('isPlainObject', () => {
  it('is true for a JSON object and for nothing else JSON can say', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject({ op: 'save' })).toBe(true);
    for (const value of [null, undefined, [], [1], 'x', '', 5, 0, true, false]) {
      expect(isPlainObject(value), String(value)).toBe(false);
    }
  });
});

describe('privacyArg', () => {
  it('passes a string through and turns everything else into one SQL will refuse', () => {
    expect(privacyArg('friends')).toBe('friends');
    expect(privacyArg('public')).toBe('public');
    expect(privacyArg('')).toBe('');
    // Not 'public': a client that sends nothing is not asking to be public.
    for (const value of [undefined, null, 5, {}, [], ['public'], true]) {
      expect(privacyArg(value), String(value)).toBe('');
    }
  });
});

// What the glue does with an error the save reports is a console line and a
// report to Sentry, neither of which a test can see; the question it asks of
// the error, and the error it hands over, are these.
describe('isMissingFunction', () => {
  it('knows PostgREST\'s and Postgres\'s answers for a function that is not there', () => {
    // What replay_throttle answers on a database that has not had 20261212140100.
    expect(isMissingFunction({
      code: 'PGRST202',
      message: 'Could not find the function public.replay_throttle(p_action, p_uid) in the schema cache',
      details: 'Searched for the function public.replay_throttle with parameters p_action, p_uid',
      hint: null,
    })).toBe(true);
    expect(isMissingFunction({ code: '42883', message: 'function public.replay_throttle(uuid, text) does not exist' })).toBe(true);
    // An Error that carries the code, as newer clients throw.
    expect(isMissingFunction(Object.assign(new Error('missing'), { code: 'PGRST202' }))).toBe(true);
    // An error that arrives with the HTTP answer attached: 404 is a function PostgREST does not know.
    expect(isMissingFunction({ status: 404, message: 'Not Found' })).toBe(true);
    expect(isMissingFunction({ code: 42883 })).toBe(true);
  });

  it('is false for every other thing a save can fail with', () => {
    for (const err of [
      // A function that is there and said no, or could not run.
      { code: 'PGRST301', message: 'JWT expired' },
      { code: '42501', message: 'permission denied for function replay_throttle' },
      { code: 'P0001', message: 'raised' },
      { code: '57014', message: 'canceling statement due to statement timeout' },
      // A table that is not there is a different migration, not this function.
      { code: 'PGRST205', message: 'Could not find the table' },
      { code: '42P01', message: 'relation does not exist' },
      { status: 500, code: '' },
      { status: 403 },
      // What a dropped connection or a throwing engine looks like.
      { code: '', message: 'TypeError: Failed to fetch' },
      new TypeError('cannot read properties of undefined'),
      new Error('rpc away'),
      {},
    ]) {
      expect(isMissingFunction(err), JSON.stringify(err) ?? String(err)).toBe(false);
    }
  });

  it('is false for anything that is not an object, and never throws', () => {
    for (const err of [null, undefined, '', 'PGRST202', '42883', 404, 0, true, false, Symbol('PGRST202')]) {
      expect(isMissingFunction(err), String(typeof err)).toBe(false);
    }
  });
});

describe('THROTTLE_MISSING_LINE', () => {
  it('names the function that is missing and the migration that adds it, in one line', () => {
    expect(THROTTLE_MISSING_LINE).toBe('replay_throttle missing: apply 20261212140100 before deploying replay');
    expect(THROTTLE_MISSING_LINE).not.toMatch(/\n/);
  });

  // The migration the line sends the owner to must be the one that defines
  // the function, or the line points at nothing.
  it('points at the migration that creates replay_throttle', () => {
    // By repo path, as the other edge tests do: under jsdom import.meta.url is
    // not a file URL.
    const dir = resolve(process.cwd(), 'supabase/migrations');
    const version = THROTTLE_MISSING_LINE.match(/apply (\d+)/)[1];
    const file = readdirSync(dir).find((name) => name.startsWith(`${version}_`));
    expect(file, `a migration ${version}`).toBeTruthy();
    expect(readFileSync(resolve(dir, file), 'utf8')).toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+(public\.)?replay_throttle\b/i);
  });
});

describe('asError', () => {
  it('hands an Error through as it is, stack and all', () => {
    const boom = new TypeError('cannot read properties');
    expect(asError(boom)).toBe(boom);
  });

  // The database's errors are plain objects, and a reporter handed one prints
  // "[object Object]" and has nothing to group by.
  it('makes an Error of a PostgREST error, with its message', () => {
    const error = asError({ code: 'PGRST202', message: 'Could not find the function public.replay_throttle', hint: null });
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Could not find the function public.replay_throttle');
  });

  it('makes an Error of anything else, saying what it was', () => {
    expect(asError('rpc away').message).toBe('rpc away');
    expect(asError(404).message).toBe('404');
    expect(asError(null).message).toBe('null');
    expect(asError(undefined).message).toBe('undefined');
    expect(asError({ message: 'm' }).message).toBe('m');
    for (const err of ['x', 5, null, undefined, {}, { code: 'X' }, { message: null }, { message: 'm' }]) {
      expect(asError(err), JSON.stringify(err) ?? String(err)).toBeInstanceOf(Error);
    }
  });
});

describe('answerSave', () => {
  it('walks a good log, then saves it, and hands back what the save said', async () => {
    const h = harness();
    const log = goodLog();
    const answer = await answerSave(log, h);
    expect(answer).toEqual({ ok: true, id: 'row-1' });
    expect(h.calls).toEqual(['throttle', 'walk', 'put']);
    expect(h.walk).toHaveBeenCalledWith(log);
    expect(h.report).not.toHaveBeenCalled();
  });

  it('answers a refusal from the save as it came', async () => {
    const h = harness({ put: vi.fn(async () => ({ ok: false, error: 'server' })) });
    expect(await answerSave(goodLog(), h)).toEqual({ ok: false, error: 'server' });
  });

  it('refuses what is not a log before it spends the player\'s pace or the engine', async () => {
    for (const log of [undefined, null, 'x', 5, [], {}, { v: 1 }, { ...goodLog(), names: 'oops' }, { ...goodLog(), a: { length: 20000 } },
      { ...goodLog(), intents: 'x' }, { ...goodLog(), intents: null }]) {
      const h = harness();
      const answer = await answerSave(log, h);
      expect(answer.ok, JSON.stringify(log)).toBe(false);
      expect(answer.error, JSON.stringify(log)).toBe('bad');
      expect(h.throttle).not.toHaveBeenCalled();
      expect(h.walk).not.toHaveBeenCalled();
      expect(h.put).not.toHaveBeenCalled();
    }
  });

  it('says size for a log past the budget, and never looks into it', async () => {
    const big = { ...goodLog(), a: Array.from({ length: 20000 }, () => 1) };
    const h = harness();
    expect(await answerSave(big, h)).toEqual({ ok: false, error: 'size' });
    expect(h.throttle).not.toHaveBeenCalled();
    expect(h.walk).not.toHaveBeenCalled();
  });

  it('says size for a log nested too deep to print, rather than throwing out of the handler', async () => {
    const nested = JSON.parse(`${'['.repeat(100000)}${']'.repeat(100000)}`);
    const h = harness();
    expect(await answerSave({ ...goodLog(), a: nested }, h)).toEqual({ ok: false, error: 'size' });
    expect(h.throttle).not.toHaveBeenCalled();
    expect(h.walk).not.toHaveBeenCalled();
  });

  it('says incompatible for another engine\'s log', async () => {
    const h = harness();
    expect(await answerSave({ ...goodLog(), v: 99 }, h)).toEqual({ ok: false, error: 'incompatible' });
    expect(h.walk).not.toHaveBeenCalled();
  });

  it('answers slow when the player is over their pace, with the engine untouched', async () => {
    const h = harness({ throttle: vi.fn(async () => false) });
    expect(await answerSave(goodLog(), h)).toEqual({ ok: false, error: 'slow' });
    expect(h.walk).not.toHaveBeenCalled();
    expect(h.put).not.toHaveBeenCalled();
  });

  it('answers server, and reports it, when the pace cannot be asked', async () => {
    const boom = new Error('rpc away');
    const h = harness({ throttle: vi.fn(async () => { throw boom; }) });
    expect(await answerSave(goodLog(), h)).toEqual({ ok: false, error: 'server' });
    expect(h.report).toHaveBeenCalledWith(boom);
    expect(h.walk).not.toHaveBeenCalled();
    expect(h.put).not.toHaveBeenCalled();
  });

  // The glue hands whatever it is given to the reporter and asks
  // isMissingFunction of it, so what arrives must be the thrown value itself:
  // not a copy, not its message, not a wrapper that has lost its code.
  it('hands the report the very thing the pace threw, once, and a missing function reads as missing', async () => {
    const postgrest = {
      code: 'PGRST202',
      message: 'Could not find the function public.replay_throttle(p_action, p_uid) in the schema cache',
      details: null,
      hint: null,
    };
    for (const thrown of [postgrest, 'rpc away', undefined, null, new Error('rpc away')]) {
      const h = harness({ throttle: vi.fn(async () => { throw thrown; }) });
      expect(await answerSave(goodLog(), h)).toEqual({ ok: false, error: 'server' });
      expect(h.report).toHaveBeenCalledTimes(1);
      expect(h.report.mock.calls[0][0]).toBe(thrown);
      expect(h.walk).not.toHaveBeenCalled();
      expect(h.put).not.toHaveBeenCalled();
    }
    const h = harness({ throttle: vi.fn(async () => { throw postgrest; }) });
    await answerSave(goodLog(), h);
    expect(isMissingFunction(h.report.mock.calls[0][0])).toBe(true);
    expect(asError(h.report.mock.calls[0][0]).message).toBe(postgrest.message);
  });

  it('does not report a pace that answered, whether it said yes or slow', async () => {
    const yes = harness();
    await answerSave(goodLog(), yes);
    expect(yes.report).not.toHaveBeenCalled();
    const slow = harness({ throttle: vi.fn(async () => false) });
    await answerSave(goodLog(), slow);
    expect(slow.report).not.toHaveBeenCalled();
  });

  it('answers bad, and reports it, when the walk throws on a log of the right shape', async () => {
    const boom = new TypeError('cannot read properties');
    const h = harness({ walk: vi.fn(() => { throw boom; }) });
    expect(await answerSave(goodLog(), h)).toEqual({ ok: false, error: 'bad' });
    expect(h.report).toHaveBeenCalledWith(boom);
    expect(h.put).not.toHaveBeenCalled();
  });

  it('passes the walk\'s own reason through, and never saves a log that does not walk', async () => {
    const h = harness({ walk: vi.fn(() => ({ ok: false, error: 'hash' })) });
    expect(await answerSave(goodLog(), h)).toEqual({ ok: false, error: 'hash' });
    expect(h.put).not.toHaveBeenCalled();
    const silent = harness({ walk: vi.fn(() => ({ ok: false })) });
    expect(await answerSave(goodLog(), silent)).toEqual({ ok: false, error: 'bad' });
    const nothing = harness({ walk: vi.fn(() => undefined) });
    expect(await answerSave(goodLog(), nothing)).toEqual({ ok: false, error: 'bad' });
    expect(nothing.put).not.toHaveBeenCalled();
  });

  it('refuses a log whose hash is not the game it plays', async () => {
    const h = harness();
    const forged = { ...goodLog(), hash: 'not-the-hash' };
    const answer = await answerSave(forged, h);
    expect(answer.ok).toBe(false);
    expect(h.put).not.toHaveBeenCalled();
  });

  it('walks with the real engine by default', async () => {
    const h = harness();
    delete h.walk;
    const answer = await answerSave(goodLog(), h);
    expect(answer).toEqual({ ok: true, id: 'row-1' });
    const forged = harness();
    delete forged.walk;
    expect((await answerSave({ ...goodLog(), hash: 'nope' }, forged)).ok).toBe(false);
    expect(forged.put).not.toHaveBeenCalled();
  });

  it('saves a house night the server dealt, walked on the house engine', async () => {
    const playerIds = COMBAT_CATALOG.slice(0, 8).map((card) => card.id);
    const opponentIds = OPPONENT_GOONS.slice(0, 4).map((card) => card.id);
    const log = packHouseLog({
      seed: 11,
      engine: HOUSE_ENGINE_VERSION,
      deal: {
        player_ids: playerIds, opponent_ids: opponentIds, difficulty: 'easy', rule: 'standard', modifier: null,
      },
      names: ['Ada', 'Chuck'],
      actions: [{ t: 'mulligan', toss: [] }, { t: 'concede' }],
    });
    expect(log?.walk).toBe('house');
    const h = harness();
    delete h.walk;
    expect(await answerSave(log, h)).toEqual({ ok: true, id: 'row-1' });
    expect(h.put).toHaveBeenCalled();
  });

  it('saves a house night the board dealt, walked from the tables that were shown', async () => {
    const player = COMBAT_CATALOG.slice(0, 6).map((card, idx) => ({
      ...card, instanceId: `p-${card.id}-${idx}`, currentHp: card.defense,
    }));
    const foe = OPPONENT_GOONS.slice(0, 3).map((card, idx) => ({
      ...card, instanceId: `o-${card.id}-${idx}`, currentHp: card.defense,
    }));
    beginBoardTape({
      hand: player.slice(0, 5), deck: player.slice(5), foeField: foe.slice(0, 1), foeDeck: foe.slice(1),
      php: 30, ohp: 25, energy: 3,
    });
    seeBoard({ php: 0, ohp: 25, hand: player.slice(0, 5), deck: player.slice(5), pf: [], of: foe.slice(0, 1) });
    noteBoard({ t: 'concede', s: 'a' });
    const log = packBoardTape(takeBoardTape(), { names: ['Ada', 'Chuck'] });
    expect(log?.board).toBe(1);
    const h = harness();
    delete h.walk;
    expect(await answerSave(log, h)).toEqual({ ok: true, id: 'row-1' });
    expect(h.put).toHaveBeenCalledWith(expect.objectContaining({ board: 1, hash: log.hash, walk: 'house' }));
  });
});

// A cached bundle from before the save check sends the player's nickname as
// they typed it: the client deploys at once and the edge function later, and
// old bundles live for days. packLog is what it called, and it hashes the
// names it is given, so a tape built here is exactly what that client sent.
function oldClientLog(names, over = {}) {
  const deckA = cardsFor(ids);
  const deckB = cardsFor(ids);
  const actions = [
    { seat: 'a', intent: { type: 'mulligan', toss: [] } },
    { seat: 'b', intent: { type: 'mulligan', toss: [] } },
    { seat: 'a', intent: { type: 'end' } },
  ];
  return packLog({
    seed: 4, deckA, deckB, rules, names, kind: 'house', actions, preserveOrder: true, ...over,
  });
}

describe('answerSave with the names an old client sends', () => {
  // [what was typed, what the bar keeps]: the seat's default when nothing is left.
  const TYPED = [
    ['Jos\u00e9', 'Jose'],
    ['Zo\u00eb', 'Zoe'],
    ["O'Brien", 'OBrien'],
    ['Ted#1', 'Ted1'],
    ['\u{1F9F8} Teddy', 'Teddy'],
    ['\u0422\u0435\u0434\u0434\u0438', 'You'],
    ['\u6CF0\u8FEA', 'You'],
    ['A', 'You'],
    ['x'.repeat(40), 'x'.repeat(24)],
    ['Mr\u00a0T', 'Mr T'],
    ['Ada\tBea', 'Ada Bea'],
    ['  Ada  ', 'Ada'],
    // The old client's `name || 'You'` lets a name of nothing but spaces through.
    ['   ', 'You'],
  ];

  it('keeps the night under names the bar can print, and says so in the stored hash', async () => {
    for (const [typed, kept] of TYPED) {
      const h = harness();
      const sent = oldClientLog([typed, 'Chuck']);
      expect(sent, typed).toBeTruthy();
      const answer = await answerSave(sent, h);
      expect(answer, typed).toEqual({ ok: true, id: 'row-1' });

      const [stored] = h.put.mock.calls[0];
      expect(stored.names, typed).toEqual([kept, 'Chuck']);
      // What is written is a log the check itself would take as it stands,
      expect(logProblem(stored), typed).toBeNull();
      for (const name of stored.names) expect(safeName(name, null), typed).toBe(name);
      // and one the engine walks to the hash it carries. The hash covers the
      // seat names, so it is the walk's own, not the one the client sent.
      const walked = playLog(stored);
      expect(walked.ok, `${typed}: ${walked.error}`).toBe(true);
      expect(walked.hash, typed).toBe(stored.hash);
      if (kept !== typed) expect(stored.hash, typed).not.toBe(sent.hash);
      // Nothing else about the night is touched.
      expect({ ...stored, names: null, hash: null }, typed).toEqual({ ...sent, names: null, hash: null });
    }
  });

  it('walks the log under the names it was sent first, then again under the clean ones', async () => {
    const h = harness();
    const sent = oldClientLog(['Jos\u00e9', 'Chuck']);
    await answerSave(sent, h);
    expect(h.calls).toEqual(['throttle', 'walk', 'walk', 'put']);
    expect(h.walk.mock.calls[0][0]).toBe(sent);
    // The second walk is not asked to agree with the client's hash: it
    // belongs to other names.
    expect(h.walk.mock.calls[1][0].names).toEqual(['Jose', 'Chuck']);
    expect(h.walk.mock.calls[1][0].hash).toBeNull();
    // The log the caller handed over is left as it was.
    expect(sent.names).toEqual(['Jos\u00e9', 'Chuck']);
  });

  it('does not walk twice, or write anything other than the log, when the names are already clean', async () => {
    const h = harness();
    const sent = oldClientLog(['Ada', 'Chuck']);
    await answerSave(sent, h);
    expect(h.calls).toEqual(['throttle', 'walk', 'put']);
    expect(h.put).toHaveBeenCalledWith(sent);
  });

  it('still checks the hash the client sent, over the names it sent, before it cleans anything', async () => {
    const h = harness();
    const forged = { ...oldClientLog(['Jos\u00e9', 'Chuck']), hash: 'not-the-hash' };
    const answer = await answerSave(forged, h);
    expect(answer).toEqual({ ok: false, error: 'hash' });
    expect(h.calls).toEqual(['throttle', 'walk']);
    expect(h.put).not.toHaveBeenCalled();
  });

  it('answers bad, and reports it, when the walk under the clean names throws or does not come out', async () => {
    const boom = new TypeError('second walk');
    const throwing = harness();
    let n = 0;
    throwing.walk = vi.fn((log) => { n += 1; if (n === 2) throw boom; return playLog(log); });
    expect(await answerSave(oldClientLog(['Jos\u00e9', 'Chuck']), throwing)).toEqual({ ok: false, error: 'bad' });
    expect(throwing.report).toHaveBeenCalledWith(boom);
    expect(throwing.put).not.toHaveBeenCalled();

    for (const second of [{ ok: false, error: 'hash' }, { ok: false }, undefined, { ok: true }, { ok: true, hash: '' }]) {
      const h = harness();
      let calls = 0;
      h.walk = vi.fn((log) => { calls += 1; return calls === 2 ? second : playLog(log); });
      const answer = await answerSave(oldClientLog(['Jos\u00e9', 'Chuck']), h);
      expect(answer.ok, JSON.stringify(second)).toBe(false);
      expect(answer.error, JSON.stringify(second)).toBe((second && second.error) || 'bad');
      expect(h.put, JSON.stringify(second)).not.toHaveBeenCalled();
    }
  });

  it('cleans before it saves, so a player\'s pace is spent and the engine asked in the order it always was', async () => {
    const slow = harness({ throttle: vi.fn(async () => false) });
    expect(await answerSave(oldClientLog(['Jos\u00e9', 'Chuck']), slow)).toEqual({ ok: false, error: 'slow' });
    expect(slow.walk).not.toHaveBeenCalled();
  });

  it('holds the cleaned log to the budget too, since cleaning can lengthen a name', async () => {
    // A ligature is one character that is three letters once it is cleaned
    // (eight of them are the longest name the bar keeps), so a log sent right
    // at the budget can be over it by the time the names are fixed.
    const ligatures = '\ufb03'.repeat(8);
    const keeps = [
      { seat: 'a', intent: { type: 'mulligan', toss: [] } },
      { seat: 'b', intent: { type: 'mulligan', toss: [] } },
    ];
    const emotes = (n) => Array.from({ length: n }, (_, i) => ({
      seat: i % 2 ? 'b' : 'a', intent: { type: 'emote', tauntId: 1 + (i % 8) },
    }));
    const pack = (n, tail) => oldClientLog([ligatures, 'x'.repeat(tail)], { actions: [...keeps, ...emotes(n)] });
    let low = 0;
    let high = 600;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (pack(mid, 2)) low = mid; else high = mid - 1;
    }
    let tail = 2;
    while (pack(low, tail + 1)) tail += 1;
    const sent = pack(low, tail);
    // Right up to the budget as it was sent, and a hash of the same length
    // after, so what tips it over is the names alone.
    expect(logBytes(sent)).toBe(REPLAY_BYTE_BUDGET);
    expect(logProblem(sent)).toBeNull();

    const h = harness();
    expect(await answerSave(sent, h)).toEqual({ ok: false, error: 'size' });
    expect(h.calls).toEqual(['throttle', 'walk', 'walk']);
    expect(h.put).not.toHaveBeenCalled();
  });

  it('refuses names that are not two short strings, however they would clean', async () => {
    const base = oldClientLog(['Ada', 'Chuck']);
    for (const names of [
      'Ada', 5, null, undefined, {}, [], ['Ada'], ['Ada', 'Bea', 'Cy'], [1, 2], ['Ada', null], ['Ada', {}], [['Ada'], 'Bea'],
      ['x'.repeat(65), 'Bea'], ['Ada', '\u{1F9F8}'.repeat(40)],
    ]) {
      const h = harness();
      const answer = await answerSave({ ...base, names }, h);
      expect(answer, JSON.stringify(names)).toEqual({ ok: false, error: 'bad' });
      expect(h.throttle, JSON.stringify(names)).not.toHaveBeenCalled();
      expect(h.put, JSON.stringify(names)).not.toHaveBeenCalled();
    }
  });
});
