import { describe, expect, it, vi } from 'vitest';
import { cardsFor } from '../../../src/lib/pvp/decks.js';
import { packLog, playLog } from '../../../src/lib/replay/codec.js';
import { answerSave, isPlainObject, privacyArg } from './guards.js';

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
});
