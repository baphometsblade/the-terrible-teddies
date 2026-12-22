import { describe, it, expect, vi } from 'vitest';
import { BOOTH, BOOTH_MAX, pickBooth } from './booth';
import { boothRemark, COMMENTATOR_PROMPT, OPPONENT_PERSONA, noteBooth } from './boothAi';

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
  it('uses a canned line when no key is set and does not call fetch', async () => {
    const fetch = vi.fn();
    const line = await boothRemark('a hit landed', { fetch, apiKey: '' });
    expect(BOOTH.naughty.turn).toContain(line);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns the model line when it fits', async () => {
    const fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: '  "Right in the stitching."  ' }] } }] }),
    }));
    const line = await boothRemark('a face hit', { fetch, apiKey: 'test-key', heat: 'naughty' });
    expect(line).toBe('Right in the stitching.');
    expect(fetch).toHaveBeenCalledOnce();
    const url = fetch.mock.calls[0][0];
    expect(url).toContain('gemini-2.5-flash');
    expect(url).toContain('key=test-key');
    const sent = JSON.parse(fetch.mock.calls[0][1].body);
    expect(sent.contents[0].parts[0].text).toContain('explicitly sexual with dark humor');
    expect(sent.contents[0].parts[0].text).toContain('utterly debauched');
  });

  it('falls back when the model is down, throws, or runs long', async () => {
    const down = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x', { fetch: down, apiKey: 'k' }));

    const boom = vi.fn(async () => { throw new Error('offline'); });
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x', { fetch: boom, apiKey: 'k' }));

    const novel = 'x'.repeat(BOOTH_MAX + 5);
    const long = vi.fn(async () => ({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: novel }] } }] }),
    }));
    expect(BOOTH.naughty.turn).toContain(await boothRemark('x', { fetch: long, apiKey: 'k' }));
  });

  it('keeps the studio brief and the debauched persona on the module', () => {
    expect(COMMENTATOR_PROMPT).toMatch(/snarky, raunchy/);
    expect(OPPONENT_PERSONA).toMatch(/utterly debauched/);
  });
});

describe('noteBooth', () => {
  it('logs one canned line and does not wait on a key', () => {
    vi.stubEnv('VITE_GEMINI_API_KEY', '');
    vi.stubEnv('VITE_BOOTH_HEAT', '');
    const logged = [];
    const last = { current: null };
    noteBooth((line) => logged.push(line), last);
    expect(logged).toHaveLength(1);
    expect(logged[0].startsWith('Booth: "')).toBe(true);
    expect(last.current).toBe(logged[0].slice('Booth: "'.length, -1));
  });
});
