import { describe, it, expect } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { DECK_SIZE, DECK_STYLES, MAX_COPIES, SORT_ORDERS, deckShape, deckWarnings } from '@/lib/deckTools';
import { deckCode, readDeckCode } from '@/lib/deckCode';
import {
  CODE_COPY, CODE_REFUSALS, DEAL_COPY, NOTES, POOL_COPY, SHAPE_COPY, SORT_LABELS, STYLE_COPY, TOOL_LABELS, WARNINGS,
  shapeWords,
} from './deckCopy';

const longestName = ALL_CARDS.map((card) => card.name).reduce((a, b) => (b.length > a.length ? b : a));
const styles = Object.values(STYLE_COPY);

// Every line at its longest, by the slot it is drawn in: [budget, lines]. The
// slots were measured at 320px, where the deck panel and both dialogs are 256
// to 272 wide.
const SLOTS = {
  'a tool or action button': [24, [
    ...Object.values(TOOL_LABELS), CODE_COPY.copy, CODE_COPY.read, CODE_COPY.load, CODE_COPY.loadHave(10),
    CODE_COPY.loadFill(9),
  ]],
  'half of the segmented choice': [11, [DEAL_COPY.fresh, DEAL_COPY.keep(9)]],
  'a style\'s name': [20, styles.map((row) => row.name)],
  'a style\'s tag': [9, styles.map((row) => row.tag)],
  'a style\'s plain line': [26, styles.map((row) => row.does)],
  'a style\'s joke': [42, styles.map((row) => row.joke)],
  'a dialog\'s kicker': [32, [DEAL_COPY.kicker, CODE_COPY.kicker]],
  'the sort list': [16, Object.values(SORT_LABELS)],
  'a note beside Undo, two lines': [48, [
    ...styles.map((row) => NOTES.dealt(row.name)), NOTES.dealtRound(9, 9), NOTES.dealtShort(9), NOTES.same,
    NOTES.filled(9), NOTES.noneLeft, NOTES.cleared, NOTES.loaded('W'.repeat(20)), NOTES.pasted(10),
    NOTES.pastedFilled(9, 9), NOTES.undone, NOTES.waiting(longestName), NOTES.swapped(longestName),
  ]],
  'a warning, three lines': [104, [
    WARNINGS.noBears({}), WARNINGS.fewBears({ count: 3 }), WARNINGS.slowStart({ turn: 10 }),
    WARNINGS.fewOpeners({ count: 2 }), WARNINGS.outOfSeason({ names: [longestName] }),
    WARNINGS.outOfSeason({ names: Array(10).fill('x') }),
  ]],
  'a line in a dialog': [104, [
    DEAL_COPY.lead, CODE_COPY.yoursHelp, CODE_COPY.yoursEmpty, CODE_COPY.copyFailed, CODE_COPY.theirsHelp,
    CODE_COPY.owned(10), CODE_COPY.missing(9, 10), CODE_COPY.noneOwned, CODE_COPY.same,
    ...Object.values(CODE_REFUSALS), POOL_COPY.nobody, SHAPE_COPY.empty,
  ]],
};

describe('the Deck Builder tools\' copy', () => {
  it.each(Object.entries(SLOTS))('fits %s', (_, [budget, lines]) => {
    for (const line of lines) {
      expect(line.length, line).toBeLessThanOrEqual(budget);
      expect(line, line).toBe(line.trim());
      expect(line, 'the House does not shout').not.toMatch(/!/);
      expect(line, 'no emoji').not.toMatch(/\p{Extended_Pictographic}/u);
      expect(line, 'no dashes standing in for a full stop').not.toMatch(/[\u2013\u2014]/);
    }
  });

  it('names every style and every order there is, and no other', () => {
    expect(Object.keys(STYLE_COPY)).toEqual(DECK_STYLES.map((style) => style.id));
    expect(Object.keys(SORT_LABELS)).toEqual(SORT_ORDERS);
    expect(new Set(styles.map((row) => row.name)).size).toBe(styles.length);
  });

  // The plain line says how a style picks, so it follows the weights.
  it('says of each style what its weights say', () => {
    for (const style of DECK_STYLES) {
      const line = STYLE_COPY[style.id].does;
      if (style.attack > style.health) expect(line).toBe('Attack before health.');
      else if (style.attack < style.health) expect(line).toBe('Health before attack.');
      else expect(line).toBe('Attack and health alike.');
    }
  });

  // deckTools.test.js shows a dealt deck is no worse than the starter one. That
  // is a floor and not a boast, so the copy makes none.
  it('promises no wins', () => {
    const all = Object.values(SLOTS).flatMap(([, lines]) => lines).join(' ');
    expect(all).not.toMatch(/\b(win|wins|winning|best|strong|stronger|strongest|better|unbeatable)\b/i);
  });

  it('has a line for every warning and every refusal', () => {
    const at = (type, cost) => ({ name: 'x', type, cost });
    const rows = [
      ...deckWarnings(Array(5).fill(at('trap', 1))),
      ...deckWarnings([...Array(3).fill(at('action', 7)), ...Array(7).fill(at('trap', 7))]),
      ...deckWarnings([at('action', 1), ...Array(9).fill(at('action', 7))]),
      ...deckWarnings([], { outOfSeason: [at('action', 1)] }),
    ];
    expect(new Set(rows.map((row) => row.id))).toEqual(new Set(Object.keys(WARNINGS)));
    for (const row of rows) expect(WARNINGS[row.id](row)).not.toMatch(/undefined|NaN/);
    const code = deckCode([1, 2, 3]);
    const reasons = ['', 'hello', code.slice(0, -2), code.replace('TT1', 'TT2'), code.replace(/.$/, 'U'), deckCode([1, 1, 1])]
      .map((text) => readDeckCode(text, ALL_CARDS).reason);
    reasons.push(readDeckCode(code, []).reason);
    expect(new Set(reasons)).toEqual(new Set(Object.keys(CODE_REFUSALS)));
  });

  it('the refusal that quotes the limits quotes the real ones', () => {
    expect([DECK_SIZE, MAX_COPIES]).toEqual([10, 2]);
    expect(CODE_REFUSALS.illegal).toContain('ten cards');
    expect(CODE_REFUSALS.illegal).toContain('two of a kind');
    expect(DEAL_COPY.fresh).toContain('ten');
  });

  // The deck in the builder is in the page and nowhere else until it is set or
  // saved, and a reload asks nothing on its way out.
  it('sends nobody off to reload without saying what it costs', () => {
    const reload = Object.values(CODE_REFUSALS).filter((line) => /reload/i.test(line));
    expect(reload).toHaveLength(2);
    for (const line of reload) expect(line).toContain('unsaved changes will be lost');
  });

  it('tells the shape in words', () => {
    const deck = [
      ...ALL_CARDS.filter((card) => card.type === 'action' && card.cost === 2).slice(0, 2),
      ALL_CARDS.find((card) => card.type === 'trap' && card.cost === 1),
      ALL_CARDS.find((card) => card.cost >= 6),
    ];
    expect(shapeWords(deckShape(deck))).toMatch(
      /^3 bears, 1 trap, 0 specials\. 1 at cost 1, 2 at cost 2, 1 at cost 6 or more\. Average cost \d\.\d\.$/,
    );
    expect(shapeWords(deckShape([]))).toBe(SHAPE_COPY.empty);
  });
});
