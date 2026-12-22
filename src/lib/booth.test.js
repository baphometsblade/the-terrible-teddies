import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { BOOTH, BOOTH_MAX, pickBooth } from './booth';

vi.mock('../utils/supabaseClient.js', () => ({
  supabase: {
    auth: { getSession: vi.fn(async () => ({ data: { session: null } })) },
    functions: { invoke: vi.fn() },
  },
}));

import { boothRemark, COMMENTATOR_PROMPT, OPPONENT_PERSONA, noteBooth, resetBoothProxy } from './boothAi';

const BANNED = /no consent|forced entry|forced submission|no safe word|kids go to sleep|children's companion|bearly legal|guard cub/i;

afterEach(() => {
  resetBoothProxy();
  vi.unstubAllEnvs();
});

describe('booth lines', () => {
  it('keeps every line short, unique, and clear of the floors', () => {
    for (const [heat, book] of Object.entries(BOOTH)) {
      for (const [pool, lines] of Object.entries(book)) {
        expect(lines.length, `${heat}.${pool}`).toBeGreaterThanOrEqual(8);
        expect(new Set(lines).size, `${heat}.${pool}`).toBe(lines.length);
        for (const line of lines) {
          expect(line.length, line).toBeLessThanOrEqual(BOOTH_MAX);
          expect(line.trim(), line).not.toBe('');
          expect(line, line).not.toMatch(BANNED);
        }
      }
    }
  });

  it('still carries lines from both old games', () => {
    const naughty = BOOTH.naughty.turn;
    expect(naughty).toContain('The teddies are eerily silent...');
    expect(naughty).toContain("That's a flirty little move!");
    expect(naughty).toContain('Was it good for you too?');
    expect(naughty).toContain("He's always ready for action. Always.");
    expect(BOOTH.nasty.turn).toContain('Danger is sexy!');
  });

  it('picks from the asked heat and does not repeat back to back', () => {
    for (let i = 0; i < 20; i++) {
      expect(BOOTH.nasty.turn).toContain(pickBooth('turn', null, 'nasty'));
    }
    let last = pickBooth('turn');
    for (let i = 0; i < 40; i++) {
      const next = pickBooth('turn', last, 'naughty');
      expect(next).not.toBe(last);
      last = next;
    }
  });

  it('falls back to naughty for an unknown heat', () => {
    expect(BOOTH.naughty.turn).toContain(pickBooth('turn', null, 'polite'));
  });
});

describe('boothRemark', () => {
  it('uses a canned line when the proxy is skipped and does not call it', async () => {
    const invoke = vi.fn();
    const line = await boothRemark('a hit landed', { invoke: null });
    expect(BOOTH.naughty.turn).toContain(line);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('returns the model line when it fits the floors', async () => {
    const invoke = vi.fn(async () => ({ line: '  "Right in the stitching."  ' }));
    const line = await boothRemark('a face hit', { invoke, heat: 'naughty' });
    expect(line).toBe('Right in the stitching.');
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke.mock.calls[0][0]).toEqual({
      situation: 'a face hit',
      heat: 'naughty',
    });
    expect(JSON.stringify(invoke.mock.calls[0][0])).not.toMatch(/key=/i);
  });

  it('falls back when the proxy is down, throws, runs long, or misses a floor', async () => {
    const down = vi.fn(async () => ({ line: null }));
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x', { invoke: down }));

    const boom = vi.fn(async () => { throw new Error('offline'); });
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x', { invoke: boom }));

    const novel = 'x'.repeat(BOOTH_MAX + 5);
    const long = vi.fn(async () => ({ line: novel }));
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x', { invoke: long }));

    const banned = vi.fn(async () => ({ line: 'Entering the no-consent zone of battle!' }));
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x', { invoke: banned }));
  });

  it('keeps the studio brief and the debauched persona on the module', () => {
    expect(COMMENTATOR_PROMPT).toMatch(/snarky, raunchy/);
    expect(OPPONENT_PERSONA).toMatch(/utterly debauched/);
  });

  it('never puts a Gemini key or a Google URL on the client path', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/boothAi.js'), 'utf8');
    expect(src).not.toMatch(/VITE_GEMINI_API_KEY/);
    expect(src).not.toMatch(/generativelanguage\.googleapis\.com/);
    expect(src).not.toMatch(/[?&]key=/);
    expect(src).toContain('booth-remark');
  });
});

describe('noteBooth', () => {
  it('logs one canned line and does not wait on the network', () => {
    vi.stubEnv('VITE_BOOTH_HEAT', '');
    const logged = [];
    const last = { current: null };
    noteBooth((line) => logged.push(line), last);
    expect(logged).toHaveLength(1);
    expect(logged[0].startsWith('Booth: "')).toBe(true);
    expect(last.current).toBe(logged[0].slice('Booth: "'.length, -1));
  });
});
