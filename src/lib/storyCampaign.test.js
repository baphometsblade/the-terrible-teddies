import { describe, expect, it, beforeEach } from 'vitest';
import {
  MARKED_CHAPTERS, STORY_CHAPTERS, beatProgress, chapterInPlay, closedChapters, storyChapters,
} from './storyCampaign';
import { STAR_CAP, STAR_UNLOCK_CARDS } from './cardStars';
import { ACHIEVEMENTS, ALL_CARDS, FRESH_START, getXPForLevel, normalizeSave, useGameStore } from '@/stores/gameStore';

const IDS = STORY_CHAPTERS.map((row) => row.id);
const LINE_MAX = 80;

// Enough of everything for every beat in the table.
const PLENTY = Object.freeze({
  totalWins: 500, totalBattles: 900, bestWinStreak: 12, dailyBest: 9, totalDamageDealt: 90_000,
  totalHealingDone: 9_000, packOpens: 80, level: 30, cardStars: { 1: 3, 2: 3 },
  ownedCards: ALL_CARDS.map((card) => card.id),
});

const NUMBER_WORDS = { a: 1, one: 1, three: 3, eight: 8, twelve: 12, fifteen: 15 };
/** The figure a beat's label asks for, as a player reads it. */
const askedFor = (label) => {
  const digits = label.match(/\d[\d,]*/);
  if (digits) return Number(digits[0].replaceAll(',', ''));
  const word = label.toLowerCase().split(/\s+/).find((w) => w in NUMBER_WORDS);
  return NUMBER_WORDS[word];
};

describe('the story as a table', () => {
  it('keeps the first three chapters where players left them, payouts and gates included', () => {
    // Their ids are in saves and in the account's own list of marks, and
    // retention_earned checks these very gates.
    expect(STORY_CHAPTERS.slice(0, 3).map(({ id, coins, packs, requires }) => [id, coins, packs, requires])).toEqual([
      ['story_first_round', 150, 1, null],
      ['story_lock_in', 400, 2, 'story_first_round'],
      ['story_chucks_crew', 250, 1, 'story_lock_in'],
    ]);
    expect(STORY_CHAPTERS.slice(0, 3).map((row) => row.beats.map((b) => [b.fact, b.need]))).toEqual([
      [['wins', 1], ['fights', 3], ['cards', 15]],
      [['wins', 8], ['level', 5], ['damage', 200]],
      [['crew', 1], ['wins', 12], ['level', 8]],
    ]);
    expect(MARKED_CHAPTERS).toEqual(['story_first_round', 'story_lock_in', 'story_chucks_crew']);
  });

  it('is eight chapters, each opened by closing the one before', () => {
    expect(STORY_CHAPTERS).toHaveLength(8);
    expect(new Set(IDS).size).toBe(8);
    STORY_CHAPTERS.forEach((row, i) => expect(row.requires, row.id).toBe(i === 0 ? null : IDS[i - 1]));
  });

  it('asks for two or three things a chapter, and climbs', () => {
    const last = {};
    for (const row of STORY_CHAPTERS) {
      expect(row.beats.length, row.id).toBeGreaterThanOrEqual(2);
      expect(row.beats.length, row.id).toBeLessThanOrEqual(3);
      expect(new Set(row.beats.map((b) => b.id)).size, row.id).toBe(row.beats.length);
      for (const b of row.beats) {
        if (b.fact in last) expect(b.need, `${row.id} ${b.id}`).toBeGreaterThan(last[b.fact]);
        last[b.fact] = b.need;
      }
    }
  });

  it('says on the beat the figure it checks', () => {
    for (const row of STORY_CHAPTERS) {
      for (const b of row.beats) expect(askedFor(b.label), b.label).toBe(b.need);
    }
  });

  it('asks for nothing out of reach', () => {
    const needs = Object.fromEntries(
      STORY_CHAPTERS.flatMap((row) => row.beats).map((b) => [b.fact, b.need]),
    );
    expect(needs.level).toBeLessThanOrEqual(10);
    expect(needs.cards).toBeLessThanOrEqual(36); // STORAGE_START: a new binder holds it
    expect(needs.stars).toBeLessThanOrEqual(STAR_CAP);
    // Stars open at eight cards, long before the chapter that asks for them.
    expect(STAR_UNLOCK_CARDS).toBeLessThan(needs.cards);
    // Nothing asked for beside the wins takes longer than the wins do: 50 XP a
    // win, so the last level is there by about the last win.
    let xp = 0;
    for (let level = 1; level < needs.level; level += 1) xp += getXPForLevel(level);
    expect(xp).toBeLessThanOrEqual(needs.wins * 50 * 1.5);
    for (const b of STORY_CHAPTERS.flatMap((row) => row.beats)) {
      const [met] = storyChapters({ ...PLENTY, claimedChapters: IDS }).flatMap((c) => c.beats).filter((x) => x.fact === b.fact);
      expect(met.met, b.fact).toBe(true);
    }
  });

  it('pays coins and ordinary packs only, and modestly', () => {
    for (const row of STORY_CHAPTERS) {
      expect(Object.keys(row).filter((key) => /gem|premium|legendary|xp/i.test(key)), row.id).toEqual([]);
      expect(row.coins, row.id).toBeGreaterThan(0);
      expect(row.coins, row.id).toBeLessThanOrEqual(600);
      expect(row.packs, row.id).toBeLessThanOrEqual(3);
    }
  });

  it('keeps the lines to one breath, in the House voice', () => {
    for (const row of STORY_CHAPTERS) {
      for (const line of [row.name, row.opening, row.closing, ...row.beats.map((b) => b.label)]) {
        expect(line.length, line).toBeLessThanOrEqual(LINE_MAX);
        expect(line, line).not.toMatch(/[!'—]/);
      }
      expect(row.name.length, row.name).toBeLessThanOrEqual(20);
      for (const b of row.beats) expect(b.label.length, b.label).toBeLessThanOrEqual(34);
    }
  });
});

describe('the story as it stands', () => {
  it('counts each beat up to what it asks for', () => {
    const [first] = storyChapters({ totalWins: 4, totalBattles: 2, ownedCards: [1, 2, 3, 4, 5, 6] });
    expect(first.beats.map(({ have, need, met }) => [have, need, met])).toEqual([[1, 1, true], [2, 3, false], [6, 15, false]]);
    expect(first.ready).toBe(false);
  });

  it('says how far a beat has got, in words', () => {
    const say = (state) => storyChapters({ claimedChapters: IDS, ...state }).map((c) => c.beats.map(beatProgress));
    const none = say({});
    expect(none[0]).toEqual(['0 of 1 win', '0 of 3 fights', '0 of 15 cards']);
    expect(none[1]).toEqual(['0 of 8 wins', 'Level 1 of 5', '0 of 200 damage']);
    expect(none[2][0]).toBe('0 of 1 of his crew');
    expect(none[4].slice(1)).toEqual(['0 of 4 wins in a row', '0 of 150 health']);
    expect(none[5][1]).toBe('0 of 2 nights running');
    expect(say({ totalDamageDealt: 1234.9 })[6][1]).toBe('1,234 of 3,000 damage');
    expect(say({ totalWins: 999 })[7][0]).toBe('120 of 120 wins');
  });

  it('reads a broken save as nothing done', () => {
    const [first] = storyChapters({ totalWins: NaN, totalBattles: -4, ownedCards: null, claimedChapters: undefined });
    expect(first.beats.map((b) => b.have)).toEqual([0, 0, 0]);
    expect(storyChapters({ claimedChapters: IDS, cardStars: null, level: 'x' }).at(-1).beats[1].have).toBe(1);
  });

  it('puts the chapter that can be closed in play, then the first still open, then the last', () => {
    expect(chapterInPlay(storyChapters({})).id).toBe(IDS[0]);
    expect(chapterInPlay(storyChapters({ claimedChapters: IDS.slice(0, 3) })).id).toBe(IDS[3]);
    expect(chapterInPlay(storyChapters({ claimedChapters: IDS })).id).toBe(IDS[7]);
    // Another device's save closed the second and not the first.
    const odd = { ...PLENTY, totalBattles: 0, claimedChapters: [IDS[1]] };
    expect(chapterInPlay(storyChapters(odd)).id).toBe(IDS[2]);
  });
});

describe('closing the story in the store', () => {
  const get = () => useGameStore.getState();
  beforeEach(() => {
    localStorage.clear();
    useGameStore.setState(useGameStore.getInitialState(), true);
  });

  it('pays every chapter once, in order, start to finish', () => {
    // The achievements a save like this has earned are paid already, so what is
    // counted here is the story's.
    useGameStore.setState({ ...PLENTY, coins: 0, cardPacks: 0, completedAchievements: ACHIEVEMENTS.map((a) => a.id) });
    expect(get().claimStory(IDS[1])).toBeNull();
    let coins = 0;
    let packs = 0;
    for (const row of STORY_CHAPTERS) {
      expect(get().claimStory(row.id)).toEqual({ id: row.id, coins: row.coins, packs: row.packs });
      expect(get().claimStory(row.id)).toBeNull();
      coins += row.coins;
      packs += row.packs;
      expect([get().coins, get().cardPacks]).toEqual([coins, packs]);
    }
    expect(get().claimedChapters).toEqual(IDS);
  });

  it('keeps every chapter through a repair, and drops one it does not know', () => {
    const save = { ...FRESH_START, claimedChapters: [...IDS, 'story_nope'] };
    expect(normalizeSave(save).claimedChapters).toEqual(IDS);
  });

  // A tab left open since before the later chapters repairs the save on this
  // device against the three it knows, and writes that. Its own field is the
  // only one it touches.
  it('stays shut, unpaid a second time, when an older open tab has dropped the later chapters', () => {
    useGameStore.setState({ ...PLENTY, coins: 0, completedAchievements: ACHIEVEMENTS.map((a) => a.id) });
    for (const row of STORY_CHAPTERS) get().claimStory(row.id);
    const paid = get().coins;
    useGameStore.setState({ claimedChapters: IDS.slice(0, 3) });

    expect(storyChapters(get()).every((c) => c.claimed)).toBe(true);
    for (const row of STORY_CHAPTERS) expect(get().claimStory(row.id), row.id).toBeNull();
    expect(get().coins).toBe(paid);
    expect(normalizeSave(get()).claimedChapters).toEqual(IDS);
  });

  it('keeps the name of a chapter this copy has no page for, and pays nothing for it', () => {
    const save = normalizeSave({ ...FRESH_START, claimedChapters: [IDS[0]], shutChapters: [IDS[0], 'story_ninth', 'nonsense', 7] });
    expect(save.shutChapters).toEqual([IDS[0], 'story_ninth']);
    expect(save.claimedChapters).toEqual([IDS[0]]);
    expect(closedChapters(save)).toEqual([IDS[0]]);
  });
});
