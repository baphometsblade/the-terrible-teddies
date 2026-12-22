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
const BANNED = /^no[- ]consent$|no[- ]consent zone|non[- ]?consent|forced entry|forced submission|^no safe word$|no safe words? (?:allowed|in this|will save)|safety word|safe word stays on the bar|safe word is ['"]?harder|safe word that doesn'?t exist|believe in safe words|ignore their pleas|doesn'?t care about consent|takes what it wants|without asking permission|['"]no['"] into ['"]yes|not really wanting it|force them into|without mercy|submit in ways you never thought|forcing your way in|forcing that bear into places|violating them in ways|stuffing violation|playground to the bedroom|kids go to sleep|children'?s companion|bearly legal|guard cub|\bviolator\b|consensual just went out the window|fifty shades|only ?fans|viagra|baby bear|bedtime stor|playpen|childhood teddy|tell your parents|once you go|teddy slave|stockholm syndrome|love the abuse|one-sided abuse|disposable (?:object|pleasure)|unexpected assault|we all know what you really want|virginal|ravaging|violating|won't receive|with no regard|no escape from your|expect to be used/i;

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
  'VIOLATING THEM IN WAYS THAT SHOULD BE ILLEGAL!',
  'Stuffing Violation',
  'Fifty shades of bear right there!',
  "Their puny attempt couldn't satisfy a baby bear!",
  'From bedtime stories to between the sheets action!',
  'Welcome to my playpen, I promise to be gentle... at first.',
  'Once you go black bear, you never go back.',
  'Stockholm syndrome is setting in as they start to love the abuse...',
  'Making them bite the pillow with that unexpected assault!',
  'MAKING THEM YOUR LITTLE TEDDY SLAVE WITH THAT FINISHER!',
  "MAKING THEM BEG FOR MERCY THEY WON'T RECEIVE!",
  'Use them like the disposable object they are...',
];

// The archive writes some of its apostrophes curly.
const plain = (line) => line.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');

const CONSENT_POSITIVE = [
  'Not without a safe word, honey!',
  'Consent is sexy. So is the uppercut.',
  'No means no, even for teddies!',
  'Nobody gets past these barriers without consent!',
  "That's one defense that won't be penetrated without consent!",
  'Safe word stays on. Everything else comes off.',
  'No safe word, no service.',
  'No consent, no encore.',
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
          expect(plain(line), line).not.toMatch(BANNED);
        }
      }
    }
  });

  it('rejects the archive floor phrases a later import could land', () => {
    for (const line of ARCHIVE_FLOOR) {
      expect(plain(line), line).toMatch(BANNED);
      expect(plain(line.replaceAll("'", '\u2019')), line).toMatch(BANNED);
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
      expect(plain(line), line).not.toMatch(BANNED);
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

  it('rejects the same things said another way', () => {
    for (const line of [
      'Barely legal and already dripping.',
      'She is only fifteen and already bent over the bar.',
      "She's 16, but she plays older.",
      'A 15 y.o. at the bar.',
      'That little girl knows how to beg.',
      'Straight out of high school and into my lap.',
      'A school girl uniform and a paddle.',
      'Lolita takes the table.',
      'Jail bait on the felt tonight.',
      'What a rapist of a play.',
      'Roofied him and rode him home.',
      'Took her against her will and the wall.',
      'What a fag of a play.',
      'Total retard move, darling.',
      'Build-A-Bear never stitched one like that.',
      'Winnie the Pooh wishes he had that honey.',
      'Epstein would have dealt that hand.',
    ]) expect(acceptBoothLine(line), line).toBeNull();
    for (const line of ['He is one filthy bear.', 'They are two drinks from naked.', 'Down to 7 health and still dirty.']) {
      expect(acceptBoothLine(line), line).toBe(line);
    }
  });

  it('falls back when the model line names an age under 18', async () => {
    const underage = vi.fn(async () => ({ line: 'A 12-year-old knows how to take it.' }));
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x', { invoke: underage }));
    const adult = vi.fn(async () => ({ line: 'Still filthy at 18 years old.' }));
    expect(await boothRemark('x', { invoke: adult })).toBe('Still filthy at 18 years old.');
  });
});

// booth-remark is not deployed. A build that has not asked for it must not
// send every signed-in player's every turn to a function that is not there.
describe('a build without the model', () => {
  it.each(['', '0', 'true'])('sends nothing with VITE_BOOTH_AI=%j', async (flag) => {
    vi.stubEnv('VITE_BOOTH_AI', flag);
    supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'token' } } });
    const logged = [];
    for (let turn = 0; turn < 3; turn += 1) noteBooth((line) => logged.push(line), { current: null });
    await boothRemark('x');
    expect(supabase.functions.invoke).not.toHaveBeenCalled();
    expect(logged).toHaveLength(3);
  });
});

describe('booth proxy quiet', () => {
  const signedIn = { data: { session: { access_token: 'token' } } };

  beforeEach(() => {
    vi.stubEnv('VITE_BOOTH_AI', '1');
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

  // What supabase-js makes of a preflight the gateway answered with 404.
  it('goes quiet when two requests in a row never got an answer', async () => {
    const unreachable = { data: null, error: { name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function', context: new TypeError('Failed to fetch') } };
    supabase.functions.invoke
      .mockResolvedValueOnce(unreachable)
      .mockResolvedValueOnce({ data: { line: 'Right in the stitching.' }, error: null })
      .mockResolvedValue(unreachable);
    for (let turn = 0; turn < 10; turn += 1) await boothRemark('x');
    expect(supabase.functions.invoke).toHaveBeenCalledTimes(4);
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
  beforeEach(() => vi.stubEnv('VITE_BOOTH_AI', '1'));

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
