// Daily/weekly challenge pool + deterministic date-based rotation.
//
// Deliberately dependency-free (no React, no gameStore import) so this module
// can be imported both by the app bundle (Challenges.jsx) and directly by
// Node in the Playwright e2e suite without dragging in Vite-only globals.
//
// Every `stat` below is one of the store's existing period-reset counters —
// see STAT_TO_STORE_FIELD. No new tracked stat is introduced: the pool only
// varies the target/name/reward/copy per stat so a rotating set can exist
// without the combat engine or gameStore gaining new instrumentation.

// Maps a challenge's `stat` key (as read by Challenges.jsx's
// getChallengeProgress) to the actual gameStore field that drives it. Used by
// challenges.test.js to guard against a typo'd `stat` producing a challenge
// that can never progress.
export const STAT_TO_STORE_FIELD = {
  dailyWins: 'todayWins',
  dailyGames: 'todayBattles',
  dailyDamage: 'todayDamageDealt',
  dailyCardsPlayed: 'todayCardsPlayed',
  weeklyWins: 'weekWins',
  weeklyBestStreak: 'weekBestStreak',
  weeklyNewCards: 'weekNewCards',
  weeklyCoinsEarned: 'weekCoinsEarned',
  weeklyPvpWins: 'weekPvpWins',
};

// Each `icon` is drawn as the challenge's emoji (Challenges.jsx), so it must be
// a real emoji that every platform draws in colour: one with emoji
// presentation (or an explicit U+FE0F), from Emoji 12.0 or earlier. Browsers
// draw emoji with the system's font, and Windows 10's stops at Emoji 12.0
// (Emoji 13.0 came with Windows 11 and Android 11), so anything newer is a
// blank box there and on Android 10. '🂠' (U+1F0A0) has no emoji form and
// drew as a flat white rectangle among colour ones; '🫙' (Emoji 14.0) and
// '🪙' (Emoji 13.0) were boxes on Windows 10. challenges.test.js holds every
// icon to this.
//
// --- Daily pool (12 candidates, 3 per tracked daily stat) -----------------
export const DAILY_POOL = [
  // dailyWins (todayWins)
  { id: 'd1', name: 'Cockblock Chuck', description: 'Win 1 battle', target: 1, reward: { type: 'coins', amount: 60 }, icon: '🥊', stat: 'dailyWins' },
  { id: 'd2', name: 'Three In One Night', description: 'Achieve victory in 3 battles', target: 3, reward: { type: 'coins', amount: 150 }, icon: '⚔️', stat: 'dailyWins' },
  { id: 'd3', name: 'Five Down And Still Up', description: 'Achieve victory in 5 battles', target: 5, reward: { type: 'pack', amount: 1 }, icon: '👑', stat: 'dailyWins' },
  // dailyGames (todayBattles)
  { id: 'd4', name: 'Win Or Walk Of Shame', description: 'Complete 3 battles (win or lose)', target: 3, reward: { type: 'coins', amount: 80 }, icon: '🕒', stat: 'dailyGames' },
  { id: 'd5', name: 'Walk Of Shame Round Five', description: 'Complete 5 battles (win or lose)', target: 5, reward: { type: 'xp', amount: 100 }, icon: '🎮', stat: 'dailyGames' },
  { id: 'd6', name: 'Grinding With Strangers', description: 'Complete 8 battles (win or lose)', target: 8, reward: { type: 'pack', amount: 1 }, icon: '🛠️', stat: 'dailyGames' },
  // dailyDamage (todayDamageDealt)
  { id: 'd7', name: 'Slap And Tickle', description: 'Deal a total of 25 damage', target: 25, reward: { type: 'coins', amount: 60 }, icon: '🩸', stat: 'dailyDamage' },
  { id: 'd8', name: 'Broke The Bed Again', description: 'Deal a total of 50 damage', target: 50, reward: { type: 'coins', amount: 100 }, icon: '💥', stat: 'dailyDamage' },
  { id: 'd9', name: 'Set The Sheets On Fire', description: 'Deal a total of 100 damage', target: 100, reward: { type: 'gems', amount: 20 }, icon: '🔥', stat: 'dailyDamage' },
  // dailyCardsPlayed (todayCardsPlayed)
  { id: 'd10', name: 'Strip Poker', description: 'Play 5 cards in battles', target: 5, reward: { type: 'coins', amount: 50 }, icon: '🎴', stat: 'dailyCardsPlayed' },
  { id: 'd11', name: 'Dealing Dirty', description: 'Play 10 cards in battles', target: 10, reward: { type: 'pack', amount: 1 }, icon: '🃏', stat: 'dailyCardsPlayed' },
  { id: 'd12', name: 'Twenty Deep And Sweating', description: 'Play 20 cards in battles', target: 20, reward: { type: 'gems', amount: 25 }, icon: '🥵', stat: 'dailyCardsPlayed' },
  { id: 'd13', name: 'Swallow All Six', description: 'Play 6 cards in battles. Chuck is pouring.', target: 6, reward: { type: 'coins', amount: 70 }, icon: '🎴', stat: 'dailyCardsPlayed' },
];

// --- Weekly pool (10 candidates across the 4 tracked weekly stats) -------
export const WEEKLY_POOL = [
  // weeklyWins (weekWins)
  { id: 'w1', name: 'Five Wins And A Cab Home', description: 'Achieve 5 victories this week', target: 5, reward: { type: 'coins', amount: 300 }, icon: '🥃', stat: 'weeklyWins' },
  { id: 'w2', name: 'Fifteen Is A Lifestyle', description: 'Achieve 15 victories this week', target: 15, reward: { type: 'gems', amount: 50 }, icon: '🏆', stat: 'weeklyWins' },
  { id: 'w3', name: 'Can’t Feel Your Legs', description: 'Achieve 25 victories this week', target: 25, reward: { type: 'legendaryPack', amount: 1 }, icon: '🍾', stat: 'weeklyWins' },
  // weeklyBestStreak (weekBestStreak)
  { id: 'w4', name: 'Back To Back To Back', description: 'Achieve a 3 game win streak this week', target: 3, reward: { type: 'pack', amount: 2 }, icon: '🎲', stat: 'weeklyBestStreak' },
  { id: 'w5', name: 'Won’t Shut The Fuck Up', description: 'Achieve a 5 game win streak this week', target: 5, reward: { type: 'pack', amount: 3 }, icon: '🔥', stat: 'weeklyBestStreak' },
  // weeklyNewCards (weekNewCards)
  { id: 'w6', name: 'Fresh Meat For The Deck', description: 'Add 3 new cards to your collection', target: 3, reward: { type: 'gems', amount: 20 }, icon: '🆕', stat: 'weeklyNewCards' },
  { id: 'w7', name: 'Take Five Strangers Home', description: 'Add 5 new cards to your collection', target: 5, reward: { type: 'gems', amount: 30 }, icon: '📚', stat: 'weeklyNewCards' },
  { id: 'w11', name: 'Bring His Crew Home', description: 'Add 2 new cards to your collection. Make them his.', target: 2, reward: { type: 'gems', amount: 15 }, icon: '🥃', stat: 'weeklyNewCards' },
  // weeklyCoinsEarned (weekCoinsEarned)
  { id: 'w8', name: "Rattle The Tip Jar", description: 'Earn 250 coins from battles', target: 250, reward: { type: 'pack', amount: 1 }, icon: '💸', stat: 'weeklyCoinsEarned' },
  { id: 'w9', name: 'Paid In Damp Notes', description: 'Earn 500 coins from battles', target: 500, reward: { type: 'legendaryPack', amount: 1 }, icon: '🤑', stat: 'weeklyCoinsEarned' },
  { id: 'w10', name: 'Rob The Whole Register', description: 'Earn 1,000 coins from battles', target: 1000, reward: { type: 'gems', amount: 75 }, icon: '💰', stat: 'weeklyCoinsEarned' },
  { id: 'w12', name: 'Slowest Threesome Ever', description: 'Win 3 live brawls', target: 3, reward: { type: 'coins', amount: 200 }, icon: '🍻', stat: 'weeklyPvpWins' },
];

const DAILY_PICK_COUNT = 4;
const WEEKLY_PICK_COUNT = 4;

// mulberry32 — small, fast, deterministic PRNG. Same integer seed always
// produces the same output sequence, which is exactly what "stable for the
// whole day/week, different across periods" needs (Math.random() would not
// be reproducible run-to-run).
function mulberry32(seed) {
  let t = seed >>> 0;
  return function () {
    t = (t + 0x6D2B79F5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

// Deterministic Fisher-Yates shuffle of [0..n) seeded by `seed`. Picking the
// first `count` entries of the shuffle gives `count` distinct, non-repeating
// indices — no duplicates within a period by construction.
function seededShuffledIndices(n, seed) {
  const rand = mulberry32(seed);
  const arr = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Integer count of calendar days for the *local* Y/M/D of `date`, computed
// via Date.UTC so DST transitions never shift the count by an hour and knock
// it off an integer day boundary. This must track the same local-calendar-day
// boundary gameStore.js uses for `dailyStatsDate` (`Date#toDateString()`), so
// the rotation flips at exactly the same midnight the stats reset at.
function localDayIndex(date) {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
}

// Monday of the ISO-ish week containing `date`, in local time — mirrors
// gameStore.js's getWeekKey() so the weekly rotation flips on the same
// Monday the weekly stats reset on.
function localMonday(date) {
  const day = date.getDay();
  const diff = date.getDate() - day + (day === 0 ? -6 : 1);
  return new Date(date.getFullYear(), date.getMonth(), diff);
}

/**
 * The Monday key the weekly challenges and the weekly reroll share with
 * gameStore's week reset (`getWeekKey`): the local Monday's `toDateString()`.
 */
export function weekKeyOf(date = new Date()) {
  return localMonday(date).toDateString();
}

/**
 * Pick `count` challenges from `pool`, stable for the given seed and free of
 * duplicates. Throws if the pool is smaller than `count` — a pool that can't
 * fill a period is a config bug, not a runtime condition to paper over.
 */
function pickChallenges(pool, count, seed) {
  if (pool.length < count) {
    throw new Error(`Challenge pool has ${pool.length} entries, need at least ${count}`);
  }
  const order = seededShuffledIndices(pool.length, seed);
  return order.slice(0, count).map((i) => pool[i]);
}

/**
 * Today's 4 daily challenges. Stable across re-renders/reopens for the same
 * calendar day; differs on other days (barring rare shuffle collisions).
 */
export function getDailyChallenges(date = new Date()) {
  return pickChallenges(DAILY_POOL, DAILY_PICK_COUNT, localDayIndex(date));
}

/**
 * This week's 4 weekly challenges. Stable across the whole Mon-Sun week;
 * differs week to week.
 */
export function getWeeklyChallenges(date = new Date()) {
  // Seed off the Monday's day-index (not `date` itself) so every day within
  // the same week resolves to the same seed — offset so it never collides
  // with a daily seed in a way that would matter (separate pools anyway, but
  // keeps the two rotations visibly independent).
  return pickChallenges(WEEKLY_POOL, WEEKLY_PICK_COUNT, localDayIndex(localMonday(date)) + 104729);
}

/**
 * Progress toward a challenge, clamped to its target.
 *
 * `stats` is any object carrying the store's challenge counters (pass the
 * store state, or a plain object in tests). Reads through STAT_TO_STORE_FIELD
 * so the mapping lives in exactly one place — the Challenges panel used to
 * carry its own switch over the same eight stats, which is two things to keep
 * in sync and one of them was bound to drift.
 */
export const challengeProgress = (challenge, stats = {}) =>
  Math.min(stats[STAT_TO_STORE_FIELD[challenge.stat]] ?? 0, challenge.target);

/** How many of these challenges are finished and not yet claimed. */
export const countClaimable = (challenges, stats = {}, claimedIds = []) =>
  challenges.filter(
    (c) => !claimedIds.includes(c.id) && challengeProgress(c, stats) >= c.target
  ).length;

// The bonus for finishing every challenge on a tab, claimed on the same ledger
// as the challenges themselves ('d'/'w'-prefixed keys, so they reset with
// their period). The Challenges dialog pays from this, and the menu's badge
// and the battle's result line count it, so the three read one table.
export const ALL_CLEAR_BONUS = Object.freeze({
  daily: Object.freeze({ key: 'd_all_bonus', gems: 25, coins: 200 }),
  weekly: Object.freeze({ key: 'w_all_bonus', gems: 100, coins: 1000 }),
});

/** Every challenge in `list` is finished, and `bonus` is not claimed yet. */
export const allClearReady = (list, stats = {}, claimed = [], bonus) =>
  list.length > 0
  && list.every((c) => challengeProgress(c, stats) >= c.target)
  && !(claimed ?? []).includes(bonus.key);

/**
 * Everything on a board that can be claimed right now: the finished,
 * unclaimed challenges of both tabs, and each all-clear bonus that is ready.
 * `board` is visibleChallenges' { daily, weekly }.
 */
export const challengesReady = (board, stats = {}, claimed = []) => {
  const ledger = claimed ?? [];
  return countClaimable(board.daily, stats, ledger)
    + countClaimable(board.weekly, stats, ledger)
    + (allClearReady(board.daily, stats, ledger, ALL_CLEAR_BONUS.daily) ? 1 : 0)
    + (allClearReady(board.weekly, stats, ledger, ALL_CLEAR_BONUS.weekly) ? 1 : 0);
};

// A reward's name in words, one and many. The claim's announcement, every
// screen-reader label in Challenges and the result panel's line all say a
// reward this way. The claim toast once printed the type key itself:
// "Claimed: 1 legendaryPack", "2 pack", "100 xp".
export const REWARD_WORDS = Object.freeze({
  coins: Object.freeze({ one: 'coin', many: 'coins' }),
  gems: Object.freeze({ one: 'gem', many: 'gems' }),
  xp: Object.freeze({ one: 'XP', many: 'XP' }),
  pack: Object.freeze({ one: 'Card Pack', many: 'Card Packs' }),
  legendaryPack: Object.freeze({ one: 'Legendary Pack', many: 'Legendary Packs' }),
});
const OTHER_WORDS = Object.freeze({ one: 'reward', many: 'rewards' });

/** "150 coins", "1 Card Pack", "100 XP": a reward in words. */
export const rewardWords = (type, amount) => {
  const words = Object.prototype.hasOwnProperty.call(REWARD_WORDS, type) ? REWARD_WORDS[type] : OTHER_WORDS;
  return `${amount.toLocaleString()} ${amount === 1 ? words.one : words.many}`;
};
