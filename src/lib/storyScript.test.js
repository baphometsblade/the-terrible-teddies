import { describe, expect, it } from 'vitest';
import { STORY_CHAPTERS } from './storyCampaign';
import {
  PART_MAX, PASSAGE_MAX, STORY_LINES, STORY_SCRIPT, TEASE_MAX, TOLD_MAX, scriptFor,
} from './storyScript';
import { pictureIsOut } from '@/data/picturesOut';
import { ALL_CARDS } from '@/stores/gameStore';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const pages = STORY_CHAPTERS.map((chapter) => ({ chapter, page: scriptFor(chapter.id) }));
const prose = ({ page }) => [page.part, page.tease, page.scene, page.after, ...Object.values(page.told)].filter(Boolean);

describe('the Back Room script', () => {
  it('has a page for every chapter and a line for every beat, and no strays', () => {
    expect(Object.keys(STORY_SCRIPT)).toEqual(STORY_CHAPTERS.map((row) => row.id));
    for (const { chapter, page } of pages) {
      expect(Object.keys(page.told), chapter.id).toEqual(chapter.beats.map((b) => b.id));
    }
  });

  it('hangs a different regular over each chapter, with a picture that is up', () => {
    const ids = pages.map(({ page }) => page.regular);
    expect(new Set(ids.map(String)).size).toBe(ids.length);
    for (const id of ids) {
      expect(ALL_CARDS.some((card) => String(card.id) === String(id)), id).toBe(true);
      expect(pictureIsOut(id), id).toBe(false);
      expect(existsSync(resolve(process.cwd(), `public/cards/${id}.webp`)), id).toBe(true);
    }
  });

  it('puts the regular in the chapter they hang over', () => {
    for (const { chapter, page } of pages) {
      const card = ALL_CARDS.find((row) => String(row.id) === String(page.regular));
      const words = [chapter.opening, chapter.closing, ...prose({ page })].join(' ').toLowerCase();
      const names = card.name.toLowerCase().split(/[\s-]+/);
      expect(names.some((name) => name.length > 3 && words.includes(name)), card.name).toBe(true);
    }
  });

  it('teases every chapter that can be shut, and only those', () => {
    for (const { chapter, page } of pages) expect(Boolean(page.tease), chapter.id).toBe(Boolean(chapter.requires));
  });

  it('fits the page', () => {
    for (const { page } of pages) {
      expect(page.part.length, page.part).toBeLessThanOrEqual(PART_MAX);
      if (page.tease) expect(page.tease.length, page.tease).toBeLessThanOrEqual(TEASE_MAX);
      for (const line of [page.scene, page.after]) expect(line.length, line).toBeLessThanOrEqual(PASSAGE_MAX);
      for (const line of Object.values(page.told)) expect(line.length, line).toBeLessThanOrEqual(TOLD_MAX);
    }
  });

  it('is told by the House: no shouting, no straight quotes, no dashes, no line twice', () => {
    const lines = [...pages.flatMap(prose), STORY_LINES.ready, STORY_LINES.done, STORY_LINES.wants, STORY_LINES.shut('Closing Time')];
    for (const line of lines) {
      expect(line, line).not.toMatch(/[!'"—–]/);
      expect(line, line).not.toMatch(/\b(?!TV)[A-Z]{3,}\b/);
    }
    expect(new Set(lines).size).toBe(lines.length);
  });

  // The figures in the prose are the ones the beats ask for. A retuned gate
  // fails here until its line is retold.
  it('says the figure of the beat it is told for', () => {
    const words = {
      story_first_round: { nights: 'three', cards: 'fifteen' },
      story_lock_in: { wins: 'eight' },
      story_chucks_crew: { wins: 'twelve' },
      story_missing_belt: { wins: 'fifty', cards: 'twenty-eight', packs: 'ten' },
      story_velvet_curtain: { wins: 'sixty-five', streak: 'four', healing: 'a hundred and fifty' },
      story_slow_confession: { wins: 'eighty', nightly: 'two', level: 'nine' },
      story_closing_time: { wins: 'a hundred', damage: 'three thousand', stars: 'three' },
      story_out_of_order: { wins: 'a hundred and twenty', level: 'ten' },
    };
    const value = {
      two: 2, three: 3, four: 4, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, 'twenty-eight': 28, fifty: 50,
      'sixty-five': 65, eighty: 80, 'a hundred': 100, 'a hundred and twenty': 120, 'a hundred and fifty': 150, 'three thousand': 3000,
    };
    for (const { chapter, page } of pages) {
      for (const [beat, said] of Object.entries(words[chapter.id])) {
        expect(page.told[beat].toLowerCase(), `${chapter.id} ${beat}`).toContain(said);
        expect(chapter.beats.find((b) => b.id === beat).need, `${chapter.id} ${beat}`).toBe(value[said]);
      }
    }
  });

  it('pays off: the belt, the red and the key all end at the same door', () => {
    const told = pages.map((row) => [row.chapter.opening, row.chapter.closing, ...prose(row)].join(' ').toLowerCase());
    const chaptersWith = (word) => told.filter((text) => text.includes(word)).length;
    expect(chaptersWith('belt')).toBeGreaterThanOrEqual(6);
    expect(chaptersWith('toilet')).toBeGreaterThanOrEqual(5);
    expect(told[0]).toContain('1979');
    expect(told[7]).toContain('nine belts');
    expect(told[2]).toContain('nine regulars');
  });
});
