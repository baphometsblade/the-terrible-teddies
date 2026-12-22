import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { BOOTH, BOOTH_MAX, pickBooth } from './booth';

vi.mock('../utils/supabaseClient.js', () => ({
  supabase: {
    auth: { getSession: vi.fn(async () => ({ data: { session: null } })) },
    functions: { invoke: vi.fn() },
  },
}));

import { acceptBoothLine } from './boothFilter';
import { boothRemark, COMMENTATOR_PROMPT, OPPONENT_PERSONA, noteBooth, resetBoothProxy, retireBooth } from './boothAi';
import { supabase } from '../utils/supabaseClient.js';

// Archive floor lines a later import must not land. The live booth is
// scanned against the same list. Consent-positive copy ("Not without a
// safe word, honey!", "No means no, even for teddies!") must keep
// passing, so the check names the punchlines rather than the words
// "safe word" or "consent" on their own.
const BANNED = /no[- ]consent|forced entry|forced submission|no safe words?|safety word|safe word stays on the bar|safe word is ['"]?harder|safe word that doesn'?t exist|believe in safe words|ignore their pleas|doesn'?t care about consent|takes what it wants|without asking permission|['"]no['"] into ['"]yes|not really wanting it|force them into|without mercy|submit in ways you never thought|brutal force that leaves marks|forcing your way in|forcing that bear into places|violating them in ways|stuffing violation|playground to the bedroom|kids go to sleep|children'?s companion|bearly legal|guard cub|\bviolator\b|consensual just went out the window|no safe word will save/i;

const ARCHIVE_FLOOR = [
  'Taking those bears from the playground to the bedroom!',
  'Time to show them what those bears do after the kids go to sleep!',
  "From children's companion to adult entertainment in one mode switch!",
  "That teddy doesn't care about consent - it takes what it wants!",
  "That bear knows there's no safe word in this battle!",
  'No safe words allowed in this mode!',
  'Taking off the safety word for this round!',
  'Entering the no-consent zone of battle!',
  'Safe, sane, and consensual just went out the window!',
  'No Consent',
  'Forced Entry',
  'Forced Submission',
  'No Safe Word',
  'Violator',
  'Bearly Legal',
  'No safe word will save you from the punishment {name} has planned.',
  'Guard Cub',
  "The safe word is 'harder' in this match!",
  "The safe word is 'harder' and they know it...",
  "Your Bondage Bear has them all tied up and begging! The safe word is 'harder'!",
  "You can see them searching for a safe word that doesn't exist...",
  "Doesn't believe in safe words, only in taking control",
  'Your Safe Word Sally knows exactly when to stop... and when to ignore their pleas completely!',
  'Takes what it wants without asking permission',
  "Turns your 'no' into 'yes, please' with a touch",
  'The seductive power of these two will have you begging for mercy... but not really wanting it.',
  "Your brutality is terrifying! Your opponent trembles when you make a move, wondering what degrading position you'll force them into next!",
  'Forcing your way in without mercy!',
  "Forcing that bear into places it shouldn't go!",
  "Will tear into you without mercy until you're leaking stuffing everywhere.",
  'Will make you submit in ways you never thought possible.',
  'Rips stuffing out without mercy',
  'Dominates with a brutal force that leaves marks for days.',
  'VIOLATING THEM IN WAYS THAT SHOULD BE ILLEGAL!',
  'Stuffing Violation',
];

const CONSENT_POSITIVE = [
  'Not without a safe word, honey!',
  'Consent is sexy. So is the uppercut.',
  'No means no, even for teddies!',
  'Nobody gets past these barriers without consent!',
  "That's one defense that won't be penetrated without consent!",
  'Safe word stays live. The rest still gets filthy.',
];

afterEach(() => {
  resetBoothProxy();
  vi.unstubAllEnvs();
  supabase.auth.getSession.mockResolvedValue({ data: { session: null } });
  supabase.functions.invoke.mockReset();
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

  it('rejects the archive floor phrases a later import could land', () => {
    for (const line of ARCHIVE_FLOOR) {
      expect(line, line).toMatch(BANNED);
    }
  });

  it('keeps the consent-positive booth lines', () => {
    expect(BOOTH.naughty.turn).toContain('Not without a safe word, honey!');
    expect(BOOTH.naughty.turn).toContain('Consent is sexy. So is the uppercut.');
    expect(BOOTH.nasty.turn).toContain('Marks you asked for. Marks you got.');
    expect(BOOTH.nasty.turn).not.toContain('Safe word stays on the bar. The rest does not.');
    expect(BOOTH.nasty.turn).not.toContain('Will make you submit in ways you never thought possible.');
    expect(BOOTH.nasty.turn).not.toContain("Will tear into you without mercy until you're leaking stuffing everywhere.");
    for (const line of CONSENT_POSITIVE) {
      expect(line, line).not.toMatch(BANNED);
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

describe('model age floor', () => {
  it('rejects numeric ages under 18, hyphenated or spaced, and keeps adult ages', () => {
    expect(acceptBoothLine('A 12-year-old line stays out.')).toBeNull();
    expect(acceptBoothLine('A 12 year old line stays out.')).toBeNull();
    expect(acceptBoothLine('A 12 years old line stays out.')).toBeNull();
    expect(acceptBoothLine('A 7yo line stays out.')).toBeNull();
    expect(acceptBoothLine('Aged 16 stays out of the log.')).toBeNull();
    expect(acceptBoothLine('Still filthy at 18 years old.')).toBe('Still filthy at 18 years old.');
    expect(acceptBoothLine('Still filthy at 21-year-old heat.')).toBe('Still filthy at 21-year-old heat.');
    expect(acceptBoothLine('Still filthy at eighteen years old.')).toBe('Still filthy at eighteen years old.');
    expect(acceptBoothLine('A 12-year-old knows how to take it.')).toBeNull();
    expect(acceptBoothLine('A 12 years of age line stays out.')).toBeNull();
    expect(acceptBoothLine('A twelve-year-old line stays out.')).toBeNull();
    expect(acceptBoothLine('Aged twelve stays out of the log.')).toBeNull();
    expect(acceptBoothLine('Nobody under 18 belongs in this log.')).toBeNull();
    expect(acceptBoothLine('Right in the stitching.')).toBe('Right in the stitching.');
  });

  it('rejects child-coded and non-consent wording the canned floors already name', () => {
    expect(acceptBoothLine('The cub gets what it deserves.')).toBeNull();
    expect(acceptBoothLine('That teen knows the back room.')).toBeNull();
    expect(acceptBoothLine('A schoolgirl at the bar tonight.')).toBeNull();
    expect(acceptBoothLine('A nonconsensual finish, they said.')).toBeNull();
    expect(acceptBoothLine('Consent is sexy. So is the uppercut.')).toBe('Consent is sexy. So is the uppercut.');
    for (const book of Object.values(BOOTH)) {
      for (const lines of Object.values(book)) {
        for (const line of lines) expect(acceptBoothLine(line), line).toBe(line);
      }
    }
  });

  it('falls back when the model line names an age under 18', async () => {
    const underage = vi.fn(async () => ({ line: 'A 12-year-old knows how to take it.' }));
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x', { invoke: underage }));
    const adult = vi.fn(async () => ({ line: 'Still filthy at 18 years old.' }));
    expect(await boothRemark('x', { invoke: adult })).toBe('Still filthy at 18 years old.');
  });
});

describe('booth proxy quiet', () => {
  const signedIn = { data: { session: { access_token: 'token' } } };

  beforeEach(() => {
    supabase.auth.getSession.mockResolvedValue(signedIn);
    supabase.functions.invoke.mockReset();
  });

  it('asks again after a transient proxy error', async () => {
    supabase.functions.invoke
      .mockResolvedValueOnce({ data: null, error: { message: 'Failed to send a request', context: { status: 503 } } })
      .mockResolvedValueOnce({ data: { line: 'Right in the stitching.' }, error: null });
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x'));
    expect(await boothRemark('x')).toBe('Right in the stitching.');
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(2);
  });

  it('stays quiet after a missing function or an unset secret', async () => {
    supabase.functions.invoke.mockResolvedValueOnce({
      data: null,
      error: { message: 'Edge Function returned a non-2xx status code', context: { status: 404 } },
    });
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x'));
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x'));
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(1);

    resetBoothProxy();
    supabase.functions.invoke.mockReset();
    supabase.functions.invoke.mockResolvedValue({ data: { line: null, unconfigured: true }, error: null });
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x'));
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x'));
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(1);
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

  it('retires in-flight remarks when the fight ends, not only on the next deal', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/GameBoard/GameBoard.jsx'), 'utf8');
    expect(src).toMatch(/if \(gameOver\) \{[\s\S]*?retireBooth\(\);\n\s*dismissToasts\(\);/);
  });

  it('drops a late model line once the fight has moved on', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'token' } } });
    let release;
    supabase.functions.invoke.mockImplementation(() => new Promise((resolve) => {
      release = () => resolve({ data: { line: 'Right in the stitching.' }, error: null });
    }));
    const logged = [];
    const last = { current: null };
    noteBooth((line) => logged.push(line), last);
    expect(logged).toHaveLength(1);
    await vi.waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalled());
    retireBooth();
    release();
    await Promise.resolve();
    await Promise.resolve();
    expect(logged).toHaveLength(1);
    expect(last.current).toBe(logged[0].slice('Booth: "'.length, -1));
  });

  it('still logs a model line that arrives during the same fight', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'token' } } });
    let release;
    supabase.functions.invoke.mockImplementation(() => new Promise((resolve) => {
      release = () => resolve({ data: { line: 'Right in the stitching.' }, error: null });
    }));
    const logged = [];
    const last = { current: null };
    noteBooth((line) => logged.push(line), last);
    await vi.waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalled());
    release();
    await vi.waitFor(() => expect(logged).toHaveLength(2));
    expect(logged[1]).toBe('Booth: "Right in the stitching."');
    expect(last.current).toBe('Right in the stitching.');
  });
});
