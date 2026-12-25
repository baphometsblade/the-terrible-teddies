import { describe, it, expect } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { mulberry32 } from '@/utils/battleSim';
import { sameDeck } from './deck';
import { STARTER_DECK_IDS } from './houseSim';
import { deckCode, readDeckCode, splitByOwned } from './deckCode';
import { toGhostId } from './social/ghostDeck';

const read = (text) => readDeckCode(text, ALL_CARDS);
const starter = [...STARTER_DECK_IDS];
const CODE = deckCode(starter);
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

describe('deckCode', () => {
  it('is short, and holds only what a chat app leaves alone', () => {
    expect(CODE).toMatch(/^TT1(-[0-9A-HJKMNP-TV-Z]{4}){6}$/);
    expect(CODE).toHaveLength(33);
  });

  // A code in somebody's chat history has to go on meaning the same deck. If
  // this fails the format moved: raise CODE_VERSION and read both.
  it('never changes for a deck that has one', () => {
    expect(CODE).toBe('TT1-M020-4060-80A0-C1W2-G2J2-NCGF');
  });

  it('is one code for one deck, whatever order it was built in', () => {
    expect(deckCode([...starter].reverse())).toBe(CODE);
  });

  it('has a number for every card, no two alike', () => {
    const filed = ALL_CARDS.map((card) => toGhostId(card.id));
    expect(filed.every((n) => Number.isInteger(n) && n > 0 && n < 1024)).toBe(true);
    expect(new Set(filed).size).toBe(ALL_CARDS.length);
  });

  it('is null for no deck, too much deck and a card nobody filed', () => {
    for (const bad of [null, [], Array(11).fill(1), ['nobody-1'], [0], [5000]]) expect(deckCode(bad)).toBeNull();
  });
});

describe('readDeckCode', () => {
  it('reads back every card in the game, at every deck size', () => {
    const all = ALL_CARDS.map((card) => card.id);
    for (let size = 1; size <= 10; size += 1) {
      for (let i = 0; i < all.length; i += size) {
        const deck = Array.from({ length: size }, (_, k) => all[(i + k) % all.length]);
        const result = read(deckCode(deck));
        expect(result.ok).toBe(true);
        expect(sameDeck(result.ids, deck)).toBe(true);
      }
    }
    expect(sameDeck(read(deckCode([1, 1, 'xm-elf', 'xm-elf'])).ids, [1, 1, 'xm-elf', 'xm-elf'])).toBe(true);
  });

  it.each([
    ['lower case', CODE.toLowerCase()],
    ['no hyphens', CODE.replaceAll('-', '')],
    ['spaces for hyphens', CODE.replaceAll('-', ' ')],
    ['long dashes', CODE.replaceAll('-', '\u2014')],
    ['a line break in the middle', `${CODE.slice(0, 18)}\n${CODE.slice(18)}`],
    ['invisible joiners', CODE.split('').join('\u200b')],
    ['full-width letters', CODE.replace(/[0-9A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))],
    ['code marks and stars', `**\`${CODE}\`**`],
    ['a message round it', `try this one, you filth: ${CODE} and tell me how it felt`],
    ['a message run on after it', `${CODE}beat that`],
    ['a letter O for a nought and an l for a one', CODE.replaceAll('0', 'O').replace('C1W2', 'ClW2')],
    ['a bad code before the good one', `TT1-ABCD no wait ${CODE}`],
  ])('survives %s', (_, text) => {
    const result = read(text);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(sameDeck(result.ids, starter)).toBe(true);
  });

  it('catches any one wrong letter and any two swapped', () => {
    const letters = CODE.slice(3).replaceAll('-', '').split('');
    const code = (list) => `TT1${list.join('')}`;
    letters.forEach((letter, i) => {
      for (const other of ALPHABET) {
        if (other === letter) continue;
        const wrong = [...letters];
        wrong[i] = other;
        expect(read(code(wrong)).ok, code(wrong)).toBe(false);
      }
      if (i > 0 && letters[i - 1] !== letter) {
        const swapped = [...letters];
        [swapped[i - 1], swapped[i]] = [letter, letters[i - 1]];
        expect(read(code(swapped)).ok, code(swapped)).toBe(false);
      }
    });
  });

  it('says what is wrong, in one of seven words', () => {
    const reason = (text) => read(text).reason;
    expect(reason('')).toBe('empty');
    expect(reason('  \n ')).toBe('empty');
    expect(reason(null)).toBe('empty');
    expect(reason('hello there')).toBe('none');
    expect(reason('sit your butt 1 seat over')).toBe('none');
    expect(reason('https://example.com/?friend=ABCD')).toBe('none');
    expect(reason('TT1-')).toBe('short');
    expect(reason(CODE.slice(0, -4))).toBe('short');
    expect(reason(CODE.replace('M020', 'M021'))).toBe('broken');
    expect(reason(CODE.replace('M020', 'UUUU'))).toBe('broken');
    expect(reason(CODE.replace('TT1', 'TT2'))).toBe('newer');
    expect(reason('TT12-ABCD-EFGH')).toBe('newer');
  });

  it('refuses a well-made code for a deck nobody may play', () => {
    expect(read(deckCode([1, 1, 1])).reason).toBe('illegal');
  });

  it('knows a card it has not got from a typing mistake', () => {
    const without = ALL_CARDS.filter((card) => card.id !== 42);
    expect(readDeckCode(CODE, without).reason).toBe('unknown');
  });

  // A code is 34 letters at most, so that is all of a message any one "TT1" in
  // it has a claim on. Read to the end from each, this paste held the page still
  // for a minute.
  it('is through a hostile paste at once, and still finds the code at the end of it', () => {
    const began = performance.now();
    expect(read('TT1M'.repeat(10000)).reason).toBe('broken');
    expect(read(`${'TT1 - '.repeat(10000)}${CODE}`).ok).toBe(true);
    expect(performance.now() - began).toBeLessThan(2000);
  });

  it('never throws and never accepts noise', () => {
    const random = mulberry32(99);
    for (let i = 0; i < 4000; i += 1) {
      const length = Math.floor(random() * 40);
      let text = i % 2 ? 'TT1-' : '';
      for (let k = 0; k < length; k += 1) text += String.fromCharCode(32 + Math.floor(random() * 95));
      expect(read(text).ok).toBe(false);
    }
  });
});

describe('splitByOwned', () => {
  it('keeps both copies of what is owned and names each missing card once', () => {
    expect(splitByOwned([1, 1, 2, 'xm-elf', 'xm-elf', 'ma-2'], [2, 1])).toEqual({
      have: [1, 1, 2],
      missing: [{ id: 'xm-elf', count: 2 }, { id: 'ma-2', count: 1 }],
    });
  });
});
