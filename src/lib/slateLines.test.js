import { describe, expect, it } from 'vitest';
import { LAST_CALL_HP } from '@/stores/gameStore';
import { FIGHT_DIFFICULTIES, FIGHT_MODES, nightOf } from './fightLog';
import { HOUSE_RULES } from './houseRules';
import {
  ASIDE_MAX, asideKind, asidesFor, BEAR_LINE_MAX, BEAR_LINES, DIFFICULTY_LABELS, EMPTY_SLATE, FIGHT_ASIDES, fightWords,
  FORM_LINE_MAX, FORM_LINES, formLine, formMood, MODE_LABELS, nightWords, NO_BEAR_LINE, ruleWords, runWords, SLATE_HEADINGS, whenWords,
} from './slateLines';

const remarks = [
  ...Object.values(FORM_LINES).flat(), ...BEAR_LINES, NO_BEAR_LINE, ...Object.values(FIGHT_ASIDES).flat(), EMPTY_SLATE.joke,
];

// The slots at 320, where e2e/meta-screens.spec.js puts every line of these
// tables in place and counts its rows: two under the pips, three beside the
// bear's card, two under a fight.
describe('the House fits its slots', () => {
  it.each(Object.entries(FORM_LINES))('on the form, %s', (_mood, pool) => {
    expect(pool.length).toBeGreaterThanOrEqual(3);
    for (const line of pool) expect(line.length, line).toBeLessThanOrEqual(FORM_LINE_MAX);
  });
  it('on the bear', () => {
    for (const line of [...BEAR_LINES, NO_BEAR_LINE]) expect(line.length, line).toBeLessThanOrEqual(BEAR_LINE_MAX);
  });
  it.each(Object.entries(FIGHT_ASIDES))('on a fight, %s', (_kind, pool) => {
    for (const line of pool) expect(line.length, line).toBeLessThanOrEqual(ASIDE_MAX);
  });
  it('in a heading: one line of small caps at 320', () => {
    for (const heading of Object.values(SLATE_HEADINGS)) expect(heading.length, heading).toBeLessThanOrEqual(24);
  });

  it('never shouts, never repeats itself, and leaves the counting to the figures', () => {
    expect(new Set(remarks).size).toBe(remarks.length);
    for (const line of remarks) {
      expect(line, line).not.toContain('!');
      expect(line, line).not.toMatch(/\d/);
      expect(line, line).not.toMatch(/\b[A-Z]{3,}\b/);
      expect(line, line).toMatch(/[.?]$/);
    }
  });
});

describe('how it is going', () => {
  const facts = (more) => ({ fights: 12, run: { won: true, run: 1 }, tenWon: 5, ten: 10, ...more });
  it('reads the run first, then the last ten', () => {
    expect(formMood(facts({ fights: 2, run: { won: true, run: 2 } }))).toBe('new');
    expect(formMood(facts({ run: { won: true, run: 3 }, tenWon: 3 }))).toBe('hot');
    expect(formMood(facts({ run: { won: false, run: 3 }, tenWon: 7 }))).toBe('cold');
    expect(formMood(facts({ tenWon: 6 }))).toBe('good');
    expect(formMood(facts({ tenWon: 4 }))).toBe('poor');
    expect(formMood(facts())).toBe('even');
    // Three fights is not ten, and still has a side to it.
    expect(formMood(facts({ fights: 3, run: { won: true, run: 1 }, tenWon: 2, ten: 3 }))).toBe('good');
  });
  it('says the same thing until there is another fight', () => {
    expect(formLine(facts(), 1234)).toBe(formLine(facts(), 1234));
    const said = new Set(Array.from({ length: 12 }, (_, seed) => formLine(facts(), seed)));
    expect(said.size).toBe(FORM_LINES.even.length);
  });
  it('words the run', () => {
    expect(runWords(null)).toBeNull();
    expect(runWords({ won: true, run: 1 })).toBe('Won the last one');
    expect(runWords({ won: false, run: 1 })).toBe('Lost the last one');
    expect(runWords({ won: true, run: 4 })).toBe('4 wins running');
    expect(runWords({ won: false, run: 2 })).toBe('2 losses running');
  });
});

describe('one fight, in plain words', () => {
  it.each([
    [{ w: 1, m: 'house', d: 'hard', n: 9, h: 12 }, 'Beat Chuck on Hard in 9 turns with 12 health left.'],
    [{ w: 0, m: 'house', d: 'easy', n: 1, h: 0 }, 'Lost to Chuck on Easy in 1 turn.'],
    [{ w: 0, m: 'house', d: 'normal', n: 4, h: 18, q: 1 }, 'Gave up against Chuck on Normal on turn 4 with 18 health left.'],
    [{ w: 1, m: 'nightly', d: 'easy', n: 7, h: 1 }, 'Won the nightly fight on Easy in 7 turns with 1 health left.'],
    [{ w: 0, m: 'ladder', n: 6, h: 0 }, 'Lost a ladder fight in 6 turns.'],
    [{ w: 0, m: 'pub', q: 1 }, 'Gave up a Pub Brawl.'],
    [{ w: 1, m: 'practice', d: 'easy' }, 'Won a practice hand on Easy.'],
    [{ w: 1 }, 'Won a fight.'],
  ])('%o', (row, words) => { expect(fightWords(row)).toBe(words); });

  it('has a name for every kind of fight, difficulty and rule the log can hold', () => {
    expect(Object.keys(MODE_LABELS).sort()).toEqual([...FIGHT_MODES].sort());
    expect(Object.keys(DIFFICULTY_LABELS)).toEqual([...FIGHT_DIFFICULTIES]);
    for (const mode of FIGHT_MODES) {
      expect(fightWords({ w: 1, m: mode })).not.toBe('Won a fight.');
      expect(fightWords({ w: 0, m: mode })).not.toBe('Lost a fight.');
      expect(fightWords({ w: 0, m: mode, q: 1 })).toMatch(/^Gave up /);
    }
    for (const rule of HOUSE_RULES) expect(ruleWords({ r: rule.id })).toBe(rule.label);
    expect(ruleWords({})).toBeNull();
    expect(ruleWords({ r: 'gone' })).toBeNull();
  });

  it('says when, on the player\'s own clock', () => {
    const now = new Date(2026, 11, 20, 14, 0);
    const at = (...date) => new Date(...date).getTime() / 1000;
    expect(whenWords(at(2026, 11, 20, 13, 5), now)).toMatch(/^Today, 1?[13]:05/);
    expect(whenWords(at(2026, 11, 19, 23, 40), now)).toMatch(/^Yesterday, /);
    expect(whenWords(at(2026, 11, 14, 21, 0), now)).toMatch(/14/);
    expect(whenWords(at(2026, 11, 14, 21, 0), now)).not.toMatch(/2026/);
    expect(whenWords(at(2025, 11, 14, 21, 0), now)).toMatch(/2025/);
    expect(nightWords(new Date(2026, 11, 20), now)).toBe('Tonight');
    expect(nightWords(new Date(2026, 11, 19), now)).toBe('Last night');
  });

  it('calls it tonight until the bar shuts, not until midnight', () => {
    const late = new Date(2026, 11, 21, 0, 40);
    const fought = new Date(2026, 11, 20, 22, 10).getTime() / 1000;
    expect(nightWords(nightOf(fought), late)).toBe('Tonight');
    expect(nightWords(new Date(2026, 11, 19), late)).toBe('Last night');
    expect(nightWords(nightOf(fought), new Date(2026, 11, 21, 5, 0))).toBe('Last night');
  });
});

describe('a remark on a fight', () => {
  it('is for a fight worth one', () => {
    expect(asideKind({ w: 0, q: 1, n: 1, h: 30 })).toBe('quit');
    expect(asideKind({ w: 1, h: LAST_CALL_HP, n: 9 })).toBe('edge');
    expect(asideKind({ w: 1, h: LAST_CALL_HP + 1, n: 9 })).toBeNull();
    expect(asideKind({ w: 1, h: 30, n: 4 })).toBe('full');
    expect(asideKind({ w: 1, h: 20, n: 5 })).toBe('quick');
    expect(asideKind({ w: 0, h: 0, n: 5 })).toBe('short');
    expect(asideKind({ w: 0, h: 0, n: 14 })).toBe('long');
    expect(asideKind({ w: 0, h: 0, n: 9 })).toBeNull();
    // A row that knows nothing gets nothing said about it.
    expect(asideKind({ w: 1 })).toBeNull();
    expect(asideKind({ w: 0 })).toBeNull();
  });

  it('comes at most twice in a list, on two different counts, the newest first', () => {
    const rows = [
      { t: 9, w: 0, q: 1 }, { t: 8, w: 0, q: 1 }, { t: 7, w: 1, h: 12, n: 9 }, { t: 6, w: 1, h: 2, n: 9 }, { t: 5, w: 0, h: 0, n: 20 },
    ];
    const said = asidesFor(rows);
    expect([...said.keys()]).toEqual([rows[0], rows[3]]);
    expect(FIGHT_ASIDES.quit).toContain(said.get(rows[0]));
    expect(FIGHT_ASIDES.edge).toContain(said.get(rows[3]));
    expect(asidesFor([]).size).toBe(0);
  });
});
