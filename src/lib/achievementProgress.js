// How far along each achievement is, from facts the save already keeps. One
// table answers three questions that used to be answered in different places:
// has it been earned (the store pays from this), how close is it (the wall in
// Player Stats draws this), and which part of the wall does it hang on.
//
// Pure: the state and the catalog are passed in, so the store can import it.
// achievementProgress.test.js fails if ACHIEVEMENTS and this table drift.

import { BUNDLED_SEASON_IDS, evergreenCards } from '@/data/seasonsCatalog';
import { NAUGHTY_LIST_CARDS } from '@/data/naughtyList';
import { HEN_DO_CARDS } from '@/data/henDoHavoc';
import { CHUCK_CARDS } from '@/data/chuckCrew';
import { liveNightlyStreak, localDateKey } from './dailyFight';
import { LEVEL_GOALS } from './levelTrack';
import { resolveLogin } from './loginStreak';
import { STAR_CAP } from './cardStars';
import { closedChapters } from './storyCampaign';

const whole = (n) => Math.max(0, Math.floor(Number(n) || 0));
const list = (value) => (Array.isArray(value) ? value : []);

/**
 * Counts the save did not keep until the wall needed them, in one field:
 *   hard    fights won on Hard
 *   clean   fights won without losing any health
 *   brawls  Pub Brawls won, ever (the store had this week's only)
 *   crawls  bar crawls finished and paid
 */
export const NO_FEATS = Object.freeze({ hard: 0, clean: 0, brawls: 0, crawls: 0 });

/**
 * The counts in a save, repaired. A save from before they were kept starts from
 * what the rest of it proves: one clean win for the achievement that asks for
 * one, this week's brawls, and the crawl it has been paid for.
 */
export const normalizeFeats = (save) => {
  const raw = save?.feats;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return Object.fromEntries(Object.keys(NO_FEATS).map((key) => [key, whole(raw[key])]));
  }
  return {
    hard: 0,
    clean: list(save?.completedAchievements).includes('perfect_win') ? 1 : 0,
    brawls: whole(save?.weekPvpWins),
    crawls: typeof save?.crawlClaimedWeek === 'string' ? 1 : 0,
  };
};

/** `feats` with the named counts raised by one. */
export const raiseFeats = (feats, ...keys) => {
  const next = { ...NO_FEATS, ...(feats || {}) };
  for (const key of keys) if (key in NO_FEATS) next[key] = whole(next[key]) + 1;
  return next;
};

const setOf = (cards) => new Set(cards.map((card) => card.id));
const CHUCK = setOf(CHUCK_CARDS);
const HEN_DO = setOf(HEN_DO_CARDS);
const NAUGHTY = setOf(NAUGHTY_LIST_CARDS);
const ownedOf = (ids) => (s) => list(s.ownedCards).filter((id) => ids.has(id)).length;
const feat = (key) => (s) => whole(s.feats?.[key]);
const starsGiven = (s) => Object.values(s.cardStars || {})
  .reduce((sum, n) => sum + Math.min(STAR_CAP, whole(n)), 0);

/** Days logged in running, or 0 once a claim today would start the count again. */
export const liveLoginStreak = (s) => (resolveLogin(s, new Date()).broken ? 0 : whole(s.consecutiveLogins));

// XP it takes to reach a level from nothing, on the store's curve (getXPForLevel:
// 100 * 1.5^(level-1) each). A level is counted in levels and measured in XP:
// level 11 of 14 is a third of the way there, not three quarters.
const xpTo = (level) => 200 * (1.5 ** (level - 1) - 1);
const levelGoal = (need) => ({
  group: 'hours',
  need,
  have: (s) => s.level,
  share: (s) => (xpTo(Math.max(1, whole(s.level))) + whole(s.xp)) / xpTo(need),
  words: 'level',
  say: (have) => `Level ${have} of ${need}`,
});

// need     how many, or a function of the catalog.
// have     where the player stands now. This is what the wall counts.
// best     the most they have ever had, where that can be more than `have`: a
//          streak is lost, and what it earned is not.
// words    what is being counted, after "3 of 5".
// say      the whole line, where "3 of 5 things" would not read.
// share    how close that is, where it is not simply have / need.
export const ACHIEVEMENT_RULES = Object.freeze({
  first_win: { group: 'fights', need: 1, have: (s) => s.totalWins },
  win_10: { group: 'fights', need: 10, have: (s) => s.totalWins, words: 'wins' },
  win_50: { group: 'fights', need: 50, have: (s) => s.totalWins, words: 'wins' },
  win_100: { group: 'fights', need: 100, have: (s) => s.totalWins, words: 'wins' },
  play_100: { group: 'fights', need: 100, have: (s) => s.totalBattles, words: 'battles' },
  win_streak_5: { group: 'fights', need: 5, have: (s) => s.currentWinStreak, best: (s) => s.bestWinStreak, words: 'in a row' },
  win_streak_10: { group: 'fights', need: 10, have: (s) => s.currentWinStreak, best: (s) => s.bestWinStreak, words: 'in a row' },

  perfect_win: { group: 'form', need: 1, have: feat('clean') },
  clean_5: { group: 'form', need: 5, have: feat('clean'), words: 'clean wins' },
  comeback: { group: 'form', need: 1, have: (s) => s.comebackWins },
  comeback_3: { group: 'form', need: 3, have: (s) => s.comebackWins, words: 'close calls' },
  hard_1: { group: 'form', need: 1, have: feat('hard') },
  hard_25: { group: 'form', need: 25, have: feat('hard'), words: 'wins on Hard' },
  deal_1000_damage: { group: 'form', need: 1000, have: (s) => s.totalDamageDealt, words: 'damage' },
  heal_500: { group: 'form', need: 500, have: (s) => s.totalHealingDone, words: 'HP healed' },

  nightly_3: { group: 'house', need: 3, have: (s) => liveNightlyStreak(s, localDateKey()), best: (s) => s.dailyBest, words: 'nights running' },
  nightly_7: { group: 'house', need: 7, have: (s) => liveNightlyStreak(s, localDateKey()), best: (s) => s.dailyBest, words: 'nights running' },
  brawl_1: { group: 'house', need: 1, have: feat('brawls') },
  brawl_10: { group: 'house', need: 10, have: feat('brawls'), words: 'brawls won' },
  crawl_3: { group: 'house', need: 3, have: feat('crawls'), words: 'crawls' },
  story_3: { group: 'house', need: 3, have: (s) => closedChapters(s).length, words: 'chapters' },

  collect_20: { group: 'binder', need: 20, have: (s) => list(s.ownedCards).length, words: 'cards' },
  collect_40: { group: 'binder', need: 40, have: (s) => list(s.ownedCards).length, words: 'cards' },
  collect_55: { group: 'binder', need: 55, have: (s) => list(s.ownedCards).length, words: 'cards' },
  // Seasonal cards are extra. A set that has left packs must not make "all"
  // impossible for a regular who missed the party.
  collect_all: {
    group: 'binder',
    need: (cards) => evergreenCards(cards).length,
    have: (s) => list(s.ownedCards).filter((id) => !BUNDLED_SEASON_IDS.has(id)).length,
    words: 'cards',
  },
  crew_5: { group: 'binder', need: 5, have: ownedOf(CHUCK), words: 'from his crew' },
  hen_5: { group: 'binder', need: 5, have: ownedOf(HEN_DO), words: 'Hen Do cards' },
  naughty_5: { group: 'binder', need: 5, have: ownedOf(NAUGHTY), words: 'Naughty cards' },
  stars_10: { group: 'binder', need: 10, have: starsGiven, words: 'stars' },
  packs_50: { group: 'binder', need: 50, have: (s) => s.packOpens, words: 'packs' },

  level_10: levelGoal(LEVEL_GOALS.level_10),
  level_25: levelGoal(LEVEL_GOALS.level_25),
  level_50: levelGoal(LEVEL_GOALS.level_50),
  daily_7: { group: 'hours', need: 7, have: liveLoginStreak, best: (s) => s.consecutiveLogins, words: 'days running' },
  daily_30: { group: 'hours', need: 30, have: liveLoginStreak, best: (s) => s.consecutiveLogins, words: 'days running' },
});

/** The wall's parts, in the order they hang. `line` is the House's, beside the name. */
export const ACHIEVEMENT_GROUPS = Object.freeze([
  { id: 'fights', name: 'Fights', line: 'What you did to Chuck.' },
  { id: 'form', name: 'How it went', line: 'He asked us not to keep a record.' },
  { id: 'house', name: 'Round the house', line: 'Rooms you were not shown.' },
  { id: 'binder', name: 'The binder', line: 'Everyone you took home.' },
  { id: 'hours', name: 'Levels and logins', line: 'You keep turning up.' },
].map((row) => Object.freeze(row)));

const count = (n) => n.toLocaleString('en-US');

/**
 * Where a player stands on one achievement: `have` and `need` (have never past
 * need), `ratio` from 0 to 1, whether the facts earn it (`met`), and `text`, the
 * count in words. A goal of one thing has no count to show, so its text is null.
 * Null for an id with no rule.
 */
export const achievementProgress = (id, state = {}, cards = []) => {
  if (!Object.prototype.hasOwnProperty.call(ACHIEVEMENT_RULES, id)) return null;
  const rule = ACHIEVEMENT_RULES[id];
  const need = typeof rule.need === 'function' ? rule.need(cards) : rule.need;
  const now = whole(rule.have(state));
  const met = need > 0 && Math.max(now, rule.best ? whole(rule.best(state)) : 0) >= need;
  const have = Math.min(now, need);
  return {
    have,
    need,
    met,
    ratio: need > 0 ? Math.min(1, rule.share ? rule.share(state) : have / need) : 0,
    text: need <= 1 ? null : (rule.say?.(have) ?? `${count(have)} of ${count(need)} ${rule.words}`),
  };
};

/** The achievements the facts have earned and the save has not been paid for, in table order. */
export const unpaidAchievements = (achievements, state, cards) => {
  const paid = new Set(list(state.completedAchievements));
  return achievements.filter((a) => !paid.has(a.id) && achievementProgress(a.id, state, cards)?.met);
};

/**
 * One announcement for several achievements at once, shaped like an achievement
 * so that the toast that draws those draws this. For a player who had already
 * done all of it when it started to count.
 */
export const backdatedNotice = (achievements) => ({
  id: `backdated:${achievements.map((a) => a.id).join('+')}`,
  name: `${achievements.length} achievements backdated`,
  reward: achievements.reduce((sum, a) => sum + a.reward, 0),
  icon: 'NotebookPen',
});

/**
 * The wall: every group with its rows, the open ones first and the closest of
 * those at the top, the finished ones after them in table order. `closest` is
 * the few open ones nearest done across the whole wall, for the strip above it:
 * only ones that have been started and have a count to show, and one of a kind,
 * so that 20, 40 and 55 cards do not fill it between them.
 */
export const wallOf = (achievements, state, cards, closestCount = 3) => {
  const paid = new Set(list(state.completedAchievements));
  const rows = achievements.map((achievement, order) => ({
    achievement,
    order,
    done: paid.has(achievement.id),
    group: ACHIEVEMENT_RULES[achievement.id]?.group,
    progress: achievementProgress(achievement.id, state, cards) ?? { have: 0, need: 1, met: false, ratio: 0, text: null },
  }));
  const nearest = (a, b) => b.progress.ratio - a.progress.ratio || a.order - b.order;
  const kinds = new Set();
  const firstOfKind = (row) => {
    const kind = ACHIEVEMENT_RULES[row.achievement.id].words;
    return !kinds.has(kind) && kinds.add(kind);
  };
  return {
    done: rows.filter((row) => row.done).length,
    total: rows.length,
    closest: rows
      .filter((row) => !row.done && row.progress.text && row.progress.ratio > 0)
      .sort(nearest)
      .filter(firstOfKind)
      .slice(0, closestCount),
    groups: ACHIEVEMENT_GROUPS.map((group) => {
      const mine = rows.filter((row) => row.group === group.id);
      return {
        ...group,
        done: mine.filter((row) => row.done).length,
        total: mine.length,
        rows: [...mine.filter((row) => !row.done).sort(nearest), ...mine.filter((row) => row.done)],
      };
    }),
  };
};
