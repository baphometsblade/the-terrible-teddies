import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  ACHIEVEMENT_GROUPS, ACHIEVEMENT_RULES, NO_FEATS, achievementProgress, backdatedNotice, normalizeFeats, raiseFeats,
  unpaidAchievements, wallOf,
} from './achievementProgress';
import { STORY_CHAPTERS } from './storyCampaign';
import { CRAWL_STOPS } from './barCrawl';
import { NIGHTLY_MILESTONES, localDateKey } from './dailyFight';
import { ACHIEVEMENT_ICONS } from './achievementIcons';
import { ACHIEVEMENTS, ALL_CARDS, SAVE_FIELDS, getXPForLevel, normalizeSave, useGameStore } from '@/stores/gameStore';
import { NAUGHTY_LIST_CARDS } from '@/data/naughtyList';
import { evergreenCards } from '@/data/seasonsCatalog';

const get = () => useGameStore.getState();
const at = (id, patch) => achievementProgress(id, { ...useGameStore.getInitialState(), ...patch }, ALL_CARDS);
const needOf = (id) => at(id, {}).need;

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
});
afterEach(() => { vi.useRealTimers(); });

describe('the rules behind the wall', () => {
  it('has one for every achievement, in a group that hangs, and none left over', () => {
    expect(Object.keys(ACHIEVEMENT_RULES).sort()).toEqual(ACHIEVEMENTS.map((a) => a.id).sort());
    const groups = ACHIEVEMENT_GROUPS.map((g) => g.id);
    for (const [id, rule] of Object.entries(ACHIEVEMENT_RULES)) expect(groups, id).toContain(rule.group);
    for (const id of groups) expect(Object.values(ACHIEVEMENT_RULES).some((rule) => rule.group === id), id).toBe(true);
  });

  // The criterion is prose and the goal is a number in another file.
  it('asks for the number its criterion states', () => {
    for (const a of ACHIEVEMENTS) {
      if (a.id === 'collect_all') continue;
      const need = needOf(a.id);
      // "Win 3 battles at 5 HP or less" states two; the first is the goal.
      const stated = Number((a.description.match(/\d[\d,]*/)?.[0] ?? '1').replace(',', ''));
      expect(need, `${a.id}: "${a.description}"`).toBe(a.id === 'comeback' ? 1 : stated);
    }
    expect(needOf('collect_all')).toBe(evergreenCards(ALL_CARDS).length);
  });

  it('asks for nothing the game does not have enough of', () => {
    expect(needOf('story_3')).toBeLessThanOrEqual(STORY_CHAPTERS.length);
    expect(needOf('naughty_5')).toBeLessThanOrEqual(NAUGHTY_LIST_CARDS.length);
    const everything = { ownedCards: ALL_CARDS.map((c) => c.id) };
    for (const id of ['collect_20', 'collect_40', 'collect_55', 'collect_all', 'crew_5', 'hen_5', 'naughty_5']) {
      expect(at(id, everything).met, id).toBe(true);
    }
    expect(CRAWL_STOPS.length).toBeGreaterThan(0);
    expect(NIGHTLY_MILESTONES.length).toBeGreaterThan(0);
  });

  it('reads only fields the save keeps', () => {
    const reads = new Set();
    const spy = new Proxy({ ...useGameStore.getInitialState() }, {
      get: (target, key) => { if (typeof key === 'string') reads.add(key); return target[key]; },
      has: (target, key) => key in target,
    });
    for (const id of Object.keys(ACHIEVEMENT_RULES)) achievementProgress(id, spy, ALL_CARDS);
    expect(reads.size).toBeGreaterThan(10);
    for (const key of reads) expect(SAVE_FIELDS, `${key} is not in the save`).toContain(key);
  });

  it('draws every one with a badge of its own', () => {
    for (const a of ACHIEVEMENTS) expect(ACHIEVEMENT_ICONS[a.icon], `${a.id}: ${a.icon}`).toBeTruthy();
    expect(ACHIEVEMENT_ICONS[backdatedNotice(ACHIEVEMENTS).icon]).toBeTruthy();
    expect(new Set(ACHIEVEMENTS.map((a) => a.icon)).size).toBe(ACHIEVEMENTS.length);
  });
});

describe('how far along', () => {
  it('counts in words, never past the goal', () => {
    expect(at('win_50', { totalWins: 37 })).toMatchObject({ have: 37, need: 50, met: false, ratio: 0.74, text: '37 of 50 wins' });
    expect(at('win_50', { totalWins: 80 })).toMatchObject({ have: 50, met: true, ratio: 1, text: '50 of 50 wins' });
    expect(at('deal_1000_damage', { totalDamageDealt: 913 }).text).toBe('913 of 1,000 damage');
    expect(at('hard_25', { feats: { ...NO_FEATS, hard: 4 } }).text).toBe('4 of 25 wins on Hard');
  });

  it('has no count for a thing done once', () => {
    expect(at('first_win', {})).toMatchObject({ met: false, text: null });
    expect(at('first_win', { totalWins: 1 })).toMatchObject({ met: true, text: null });
  });

  it('shows the streak you are on and pays for the best you had', () => {
    expect(at('win_streak_10', { currentWinStreak: 2, bestWinStreak: 12 })).toMatchObject({ met: true, have: 2, ratio: 0.2 });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 10, 20));
    const yesterday = localDateKey(new Date(2026, 5, 9, 20));
    expect(at('nightly_7', { dailyKey: yesterday, dailyStreak: 4, dailyBest: 5, dailyResult: 'win' })).toMatchObject({ have: 4, met: false });
    expect(at('nightly_7', { dailyKey: '2026-06-01', dailyStreak: 4, dailyBest: 7, dailyResult: 'win' })).toMatchObject({ have: 0, met: true });
  });

  // The save keeps the number until the next claim, which starts again at 1.
  it('counts a run of logins only while a claim today would carry it on', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 10, 20));
    const last = (day, patch) => ({ lastLoginDate: new Date(2026, 5, day).toDateString(), consecutiveLogins: 25, ...patch });
    const claim = (patch) => {
      useGameStore.setState(patch);
      return get().checkDailyLogin()?.consecutive ?? get().consecutiveLogins;
    };
    for (const [save, days, claimed] of [
      [last(10), 25, 25], // today's is taken
      [last(9), 25, 26],
      [last(8, { streakShields: 1 }), 25, 26], // one night missed, and forgiven
      [last(8, { streakShields: 0 }), 0, 1],
      [last(2, { streakShields: 1 }), 0, 1],
    ]) {
      expect(at('daily_30', save).have, save.lastLoginDate).toBe(days);
      expect(claim(save), save.lastLoginDate).toBe(claimed);
    }
    // A run that got there is owed, however long ago it ended.
    expect(at('daily_7', last(2, { consecutiveLogins: 9 }))).toMatchObject({ have: 0, met: true });
  });

  // Level 11 of 14 is a third of the XP, not three quarters of it.
  it('counts a level in levels and measures it in the XP the store asks for', () => {
    const xpTo = (level) => { let sum = 0; for (let l = 1; l < level; l += 1) sum += 100 * (1.5 ** (l - 1)); return sum; };
    const half = at('level_50', { level: 11, xp: 0 });
    expect(half.text).toBe(`Level 11 of ${half.need}`);
    expect(half.ratio).toBeCloseTo(xpTo(11) / xpTo(half.need), 6);
    expect(at('level_50', { level: 1, xp: 0 }).ratio).toBe(0);
    // The curve in this file is the store's own, to within its rounding.
    let sum = 0;
    for (let l = 1; l < half.need; l += 1) sum += getXPForLevel(l);
    expect(Math.abs(xpTo(half.need) - sum)).toBeLessThan(half.need);
    // An inch short is not there.
    const inch = at('level_50', { level: half.need - 1, xp: getXPForLevel(half.need - 1) - 1 });
    expect(inch.met).toBe(false);
    expect(inch.ratio).toBeLessThan(1);
  });

  it('survives a save with nothing in it', () => {
    for (const id of Object.keys(ACHIEVEMENT_RULES)) {
      const p = achievementProgress(id, {}, ALL_CARDS);
      expect(Number.isFinite(p.ratio), id).toBe(true);
      expect(p.met, id).toBe(false);
    }
    expect(achievementProgress('toString', {}, ALL_CARDS)).toBeNull();
    expect(achievementProgress('no_such', {}, ALL_CARDS)).toBeNull();
  });
});

describe('the counts the save did not keep before', () => {
  it('start from what the rest of an old save proves', () => {
    expect(normalizeFeats({})).toEqual(NO_FEATS);
    expect(normalizeFeats({ completedAchievements: ['perfect_win'], weekPvpWins: 2, crawlClaimedWeek: '2026-W10' }))
      .toEqual({ hard: 0, clean: 1, brawls: 2, crawls: 1 });
  });

  it('are kept as they are once there, and repaired', () => {
    expect(normalizeFeats({ feats: { hard: 3, clean: '4', brawls: -2, crawls: NaN, extra: 9 }, weekPvpWins: 8 }))
      .toEqual({ hard: 3, clean: 4, brawls: 0, crawls: 0 });
    expect(normalizeSave({ feats: 'x' }).feats).toEqual(NO_FEATS);
    expect(raiseFeats({ hard: 1 }, 'hard', null, 'clean', 'nonsense')).toEqual({ hard: 2, clean: 1, brawls: 0, crawls: 0 });
    expect(raiseFeats(undefined, null)).toEqual(NO_FEATS);
  });
});

describe('the wall', () => {
  const state = {
    ...useGameStore.getInitialState(),
    totalWins: 37, totalBattles: 71, totalDamageDealt: 913, totalHealingDone: 100,
    completedAchievements: ['first_win', 'win_10'],
  };
  const wall = wallOf(ACHIEVEMENTS, state, ALL_CARDS);
  const rows = wall.groups.flatMap((g) => g.rows);

  it('hangs every achievement once', () => {
    expect(rows.map((row) => row.achievement.id).sort()).toEqual(ACHIEVEMENTS.map((a) => a.id).sort());
    expect([wall.done, wall.total]).toEqual([2, ACHIEVEMENTS.length]);
    expect(wall.groups.reduce((sum, g) => sum + g.done, 0)).toBe(2);
    expect(wall.groups.reduce((sum, g) => sum + g.total, 0)).toBe(ACHIEVEMENTS.length);
  });

  it('puts the open ones first, nearest done at the top, and the finished ones last', () => {
    for (const group of wall.groups) {
      const open = group.rows.filter((row) => !row.done);
      expect(group.rows.slice(0, open.length)).toEqual(open);
      const ratios = open.map((row) => row.progress.ratio);
      expect(ratios, group.id).toEqual([...ratios].sort((a, b) => b - a));
    }
  });

  it('picks the closest across all of it: started, unfinished, and one of a kind', () => {
    expect(wall.closest.map((row) => row.achievement.id)).toEqual(['deal_1000_damage', 'win_50', 'play_100']);
    const words = wall.closest.map((row) => ACHIEVEMENT_RULES[row.achievement.id].words);
    expect(new Set(words).size).toBe(words.length);
    // Nothing started, nothing close.
    expect(wallOf(ACHIEVEMENTS, { level: 1, xp: 0 }, ALL_CARDS).closest).toEqual([]);
    // Nothing left, nothing close.
    expect(wallOf(ACHIEVEMENTS, { ...state, completedAchievements: ACHIEVEMENTS.map((a) => a.id) }, ALL_CARDS).closest).toEqual([]);
  });

  it('keeps its own lines in the House voice and short', () => {
    for (const { name, line } of ACHIEVEMENT_GROUPS) {
      expect(name.length, name).toBeLessThanOrEqual(20);
      expect(line.length, line).toBeLessThanOrEqual(36);
      expect(`${name}${line}`).not.toMatch(/[!']/);
    }
  });
});

describe('paying for what is earned', () => {
  const total = (ids) => ACHIEVEMENTS.filter((a) => ids.includes(a.id)).reduce((sum, a) => sum + a.reward, 0);

  it('pays each once, and announces a few of them one by one', () => {
    useGameStore.setState({ coins: 0, totalWins: 10, currentWinStreak: 5, bestWinStreak: 5 });
    const paid = get().settleAchievements().map((a) => a.id);
    expect(paid).toEqual(['first_win', 'win_10', 'win_streak_5']);
    expect(get().coins).toBe(total(paid));
    expect(get().pendingAchievements.map((a) => a.id)).toEqual(paid);
    expect(get().settleAchievements()).toEqual([]);
    expect(get().coins).toBe(total(paid));
  });

  it('says a pile of them as one entry', () => {
    useGameStore.setState({ coins: 0, totalWins: 100, totalBattles: 100, currentWinStreak: 5, bestWinStreak: 5 });
    const paid = get().settleAchievements();
    expect(paid.length).toBeGreaterThan(4);
    const [notice, ...rest] = get().pendingAchievements;
    expect(rest).toEqual([]);
    expect(notice).toMatchObject({ name: `${paid.length} achievements backdated`, reward: total(paid.map((a) => a.id)) });
    expect(get().completedAchievements).toEqual(paid.map((a) => a.id));
  });

  it('is one entry for two when it is catching a save up, and itself when it is one', () => {
    useGameStore.setState({ totalWins: 10 });
    get().settleAchievements({ together: true });
    expect(get().pendingAchievements).toHaveLength(1);
    expect(get().pendingAchievements[0].name).toBe('2 achievements backdated');
    useGameStore.setState({ pendingAchievements: [], totalBattles: 100 });
    get().settleAchievements({ together: true });
    expect(get().pendingAchievements.map((a) => a.id)).toEqual(['play_100']);
  });

  it('knows what is unpaid without paying it', () => {
    const state = { totalWins: 10, completedAchievements: ['first_win'] };
    expect(unpaidAchievements(ACHIEVEMENTS, state, ALL_CARDS).map((a) => a.id)).toEqual(['win_10']);
  });
});

describe('the facts, as the game moves them', () => {
  // recordBattleResult(won, damageDealt, healingDone, finalHP, cardsPlayed, damageTaken)
  const fight = (won, { hp = 20, taken = 10 } = {}) => get().recordBattleResult(won, 10, 0, hp, 3, taken);

  it('counts a win on Hard, and neither a loss nor an easier night', () => {
    useGameStore.setState({ difficulty: 'normal' });
    fight(true);
    useGameStore.setState({ difficulty: 'hard' });
    fight(false);
    expect(get().feats.hard).toBe(0);
    fight(true);
    expect(get().feats.hard).toBe(1);
    expect(get().completedAchievements).toContain('hard_1');
  });

  it('counts a clean win by the damage taken, and pays for five', () => {
    fight(true, { hp: 30, taken: 4 }); // healed back to full
    expect(get().feats.clean).toBe(0);
    for (let i = 0; i < 5; i += 1) fight(true, { hp: 30, taken: 0 });
    expect(get().feats.clean).toBe(5);
    expect(get().completedAchievements).toEqual(expect.arrayContaining(['perfect_win', 'clean_5']));
    fight(false, { hp: 30, taken: 0 }); // conceded unhurt
    expect(get().feats.clean).toBe(5);
  });

  it('counts brawls won for good, where the store had this week’s only', () => {
    get().recordLiveBrawl({ won: true });
    get().recordLiveBrawl({ won: false });
    expect(get().feats.brawls).toBe(1);
    expect(get().completedAchievements).toContain('brawl_1');
    useGameStore.setState({ feats: { ...get().feats, brawls: 9 } });
    get().recordLiveBrawl({ won: true });
    expect(get().completedAchievements).toContain('brawl_10');
  });

  it('counts a bar crawl once it is paid', () => {
    get().syncPeriods();
    useGameStore.setState({
      totalBattles: 20, weekBattles: 9, weekWins: 9, weekDamage: 999, weekDamageDealt: 999, weekCards: 99, weekCardsPlayed: 99,
      feats: { ...NO_FEATS, crawls: 2 },
    });
    const receipt = get().claimBarCrawl();
    expect(receipt).not.toBeNull();
    expect(get().feats.crawls).toBe(3);
    expect(get().completedAchievements).toContain('crawl_3');
    expect(get().claimBarCrawl()).toBeNull();
    expect(get().feats.crawls).toBe(3);
  });

  it('pays for stars, chapters and nights as they come', () => {
    const ids = ALL_CARDS.slice(0, 5).map((c) => c.id);
    useGameStore.setState({ cardStars: Object.fromEntries(ids.map((id) => [String(id), 2])), ownedCards: ids });
    get().settleAchievements();
    expect(get().completedAchievements).toContain('stars_10');
    useGameStore.setState({ claimedChapters: STORY_CHAPTERS.slice(0, 3).map((c) => c.id) });
    get().settleAchievements();
    expect(get().completedAchievements).toContain('story_3');
    useGameStore.setState({ dailyBest: 3 });
    get().settleAchievements();
    expect(get().completedAchievements).toContain('nightly_3');
    expect(get().completedAchievements).not.toContain('nightly_7');
  });

  // A pack the server rolled goes in through a door of its own, which used to
  // pay for the collection and for nothing else.
  it('pays for the packs opened, whoever rolled them', () => {
    useGameStore.setState({ packOpens: 49, cardPacks: 1 });
    expect(get().openCardPack('regular')).toBeTruthy();
    expect(get().completedAchievements).toContain('packs_50');
  });
});
