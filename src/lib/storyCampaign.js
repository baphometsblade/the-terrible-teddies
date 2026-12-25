// The Back Room's story: eight chapters, in order, each opened by closing the
// one before it. They do not start a fight. The fights the player already has
// are the beats, and the house talks over them.
//
// This file is the rules (what a chapter asks for and what it pays) and the
// two lines each chapter opens and closes on. The store reads it, so the long
// prose lives in storyScript.js, which only the Back Room loads.
//
// Every fact a beat counts only ever goes up between resets, so a beat once
// met stays met. Levels stop at 10: level 8 is about 64 wins, 10 about 150.

const count = (value) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const many = (value) => (Array.isArray(value) ? value.length : 0);

// What a beat can count, and the words its progress is said in.
const FACTS = Object.freeze({
  wins: { of: (s) => count(s.totalWins), one: 'win', many: 'wins' },
  fights: { of: (s) => count(s.totalBattles), one: 'fight', many: 'fights' },
  streak: { of: (s) => count(s.bestWinStreak), one: 'win in a row', many: 'wins in a row' },
  nightly: { of: (s) => count(s.dailyBest), one: 'night running', many: 'nights running' },
  cards: { of: (s) => many(s.ownedCards), one: 'card', many: 'cards' },
  packs: { of: (s) => count(s.packOpens), one: 'pack', many: 'packs' },
  damage: { of: (s) => count(s.totalDamageDealt), one: 'damage', many: 'damage' },
  healing: { of: (s) => count(s.totalHealingDone), one: 'health', many: 'health' },
  crew: {
    of: (s) => (s.ownedCards || []).filter((id) => String(id).startsWith('ck-')).length,
    one: 'of his crew',
    many: 'of his crew',
  },
  stars: {
    of: (s) => Object.values(s.cardStars || {}).reduce((sum, n) => sum + count(n), 0),
    one: 'star',
    many: 'stars',
  },
  level: { of: (s) => Math.max(1, count(s.level)) },
});

const beat = (id, fact, need, label) => Object.freeze({ id, fact, need, label });

const chapter = (row) => Object.freeze({ ...row, beats: Object.freeze(row.beats) });

// The first three are the ones the account has a mark for: their ids are the
// allowlist in 20261107160000_retention_marks.sql, and their gates are the
// ones retention_earned checks (20261205210000), so neither can move here
// without a migration. The rest are kept by the save alone.
export const STORY_CHAPTERS = Object.freeze([
  chapter({
    id: 'story_first_round',
    name: 'The First Round',
    opening: 'You came in to use the toilet. That was four drinks and one belt ago.',
    closing: 'The bartender used your first name. Slowly. You are in trouble.',
    requires: null,
    marked: true,
    coins: 150,
    packs: 1,
    beats: [
      beat('win', 'wins', 1, 'Win a fight'),
      beat('nights', 'fights', 3, 'Sit three fights'),
      beat('cards', 'cards', 15, 'Take fifteen home'),
    ],
  }),
  chapter({
    id: 'story_lock_in',
    name: 'The Lock-in',
    opening: 'They locked the door and finished the bottle. Now they are spinning it.',
    closing: 'You have a key. Try not to lose it down someone’s dress.',
    requires: 'story_first_round',
    marked: true,
    coins: 400,
    packs: 2,
    beats: [
      beat('wins', 'wins', 8, 'Win eight fights'),
      beat('level', 'level', 5, 'Reach level 5'),
      beat('damage', 'damage', 200, 'Deal 200 damage'),
    ],
  }),
  chapter({
    id: 'story_chucks_crew',
    name: 'The House Pour',
    opening: 'He pours heavy for the ones he likes. Yours is running down your wrist.',
    closing: 'A stool has your name on it. It has seen more of you than your doctor.',
    requires: 'story_lock_in',
    marked: true,
    coins: 250,
    packs: 1,
    beats: [
      beat('crew', 'crew', 1, 'Own one of his crew'),
      beat('wins', 'wins', 12, 'Win twelve fights'),
      beat('level', 'level', 8, 'Reach level 8'),
    ],
  }),
  chapter({
    id: 'story_missing_belt',
    name: 'The Missing Belt',
    opening: 'Stitches knows who has your belt. He charges by the detail.',
    closing: 'Petra has it. You gave it to her. On one knee, with a speech.',
    requires: 'story_chucks_crew',
    coins: 300,
    packs: 1,
    beats: [
      beat('wins', 'wins', 50, 'Win 50 fights'),
      beat('cards', 'cards', 28, 'Own 28 cards'),
      beat('packs', 'packs', 10, 'Open 10 packs'),
    ],
  }),
  chapter({
    id: 'story_velvet_curtain',
    name: 'The Velvet Curtain',
    opening: 'You may look at the belt. The rule about touching has not changed.',
    closing: 'She lost it at cards, to a priest. It was already on the table.',
    requires: 'story_missing_belt',
    coins: 300,
    packs: 1,
    beats: [
      beat('wins', 'wins', 65, 'Win 65 fights'),
      beat('streak', 'streak', 4, 'Win 4 in a row'),
      beat('healing', 'healing', 150, 'Heal 150 health'),
    ],
  }),
  chapter({
    id: 'story_slow_confession',
    name: 'The Slow Confession',
    opening: 'The box is built for one. He says you will both manage.',
    closing: 'Everyone in this bar came in to use the toilet. Nobody has.',
    requires: 'story_velvet_curtain',
    coins: 350,
    packs: 2,
    beats: [
      beat('wins', 'wins', 80, 'Win 80 fights'),
      beat('nightly', 'nightly', 2, 'Win the Nightly 2 nights running'),
      beat('level', 'level', 9, 'Reach level 9'),
    ],
  }),
  chapter({
    id: 'story_closing_time',
    name: 'Closing Time',
    opening: 'Chuck rings the bell, kills the music and asks for the key back.',
    closing: 'He hands it back warm. Go on, then, he says. Mind the lid.',
    requires: 'story_slow_confession',
    coins: 400,
    packs: 2,
    beats: [
      beat('wins', 'wins', 100, 'Win 100 fights'),
      beat('damage', 'damage', 3000, 'Deal 3,000 damage'),
      beat('stars', 'stars', 3, 'Put 3 stars on your cards'),
    ],
  }),
  chapter({
    id: 'story_out_of_order',
    name: 'Out of Order',
    opening: 'The door opens. The light is on. There is already somebody in there.',
    closing: 'You came in to use the toilet. You have been drinking it since the first round.',
    requires: 'story_closing_time',
    coins: 600,
    packs: 3,
    beats: [
      beat('wins', 'wins', 120, 'Win 120 fights'),
      beat('level', 'level', 10, 'Reach level 10'),
    ],
  }),
]);

/** The chapters the account keeps a mark for (retentionMarks.js). */
export const MARKED_CHAPTERS = Object.freeze(STORY_CHAPTERS.filter((row) => row.marked).map((row) => row.id));

/** "5 of 8 wins", "Level 6 of 8": how far a beat has got, in words. */
export const beatProgress = ({ fact, have, need }) => {
  if (fact === 'level') return `Level ${have} of ${need}`;
  const words = FACTS[fact];
  return `${have.toLocaleString('en-US')} of ${need.toLocaleString('en-US')} ${need === 1 ? words.one : words.many}`;
};

/**
 * Every chapter this save has closed, known to this copy of the game or not,
 * from its two lists.
 *
 * `claimedChapters` alone loses a chapter the moment an older copy of the game
 * repairs the save against its own, shorter table, and the player would be paid
 * for it again. `shutChapters` is a name such a copy does not know, so what it
 * writes on this device leaves the list as it was.
 */
export const wellFormedChapters = (state) => [...new Set([state?.claimedChapters, state?.shutChapters]
  .flatMap((ids) => (Array.isArray(ids) ? ids : []))
  .filter((id) => typeof id === 'string' && /^story_[a-z0-9_]{1,40}$/.test(id)))];

/** The ones this copy has a page for, in the order of the book. */
export const closedChapters = (state) => {
  const held = new Set(wellFormedChapters(state));
  return STORY_CHAPTERS.filter((row) => held.has(row.id)).map((row) => row.id);
};

/**
 * Every chapter as it stands for this save. `ready` is every beat met and the
 * chapter before it closed; a closed chapter keeps `ready`, so ask for
 * `ready && !claimed` to know what can be closed now. `have` stops at `need`.
 */
export const storyChapters = (state = {}) => {
  const claimed = new Set(closedChapters(state));
  return STORY_CHAPTERS.map((row, i) => {
    const locked = Boolean(row.requires) && !claimed.has(row.requires);
    const beats = row.beats.map(({ id, fact, need, label }) => {
      const have = Math.min(need, FACTS[fact].of(state));
      return { id, label, fact, need, have, met: !locked && have >= need };
    });
    return {
      id: row.id,
      number: i + 1,
      name: row.name,
      opening: row.opening,
      closing: row.closing,
      coins: row.coins,
      packs: row.packs,
      locked,
      claimed: claimed.has(row.id),
      ready: !locked && beats.every((b) => b.met),
      beats,
    };
  });
};

/**
 * The chapter in play: one that can be closed now, else the first one open and
 * not closed, else the last (every chapter is closed). Ready comes first
 * because a save can close a later chapter and lack an earlier one, and the
 * payout should not wait behind it.
 */
export const chapterInPlay = (chapters) => (
  chapters.find((row) => row.ready && !row.claimed)
  || chapters.find((row) => !row.locked && !row.claimed)
  || chapters[chapters.length - 1]
);
