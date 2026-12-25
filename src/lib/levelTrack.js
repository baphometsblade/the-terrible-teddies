// A tab the house runs beside the season pass. Reaching the level is the
// whole rule. Coins and ordinary packs only.
//
// Where the levels sit. A level takes 100 * 1.5^(level-1) XP and a win pays 50,
// so level 8 is about 65 wins, 10 about 150, 12 about 340 and 14 about 775.
// Level 20 would be nine thousand and level 50 will never happen. The table
// used to run to 50, so half of it was a wall. It ends at 14 now, with a row
// for most levels on the way.
//
// `mark` is the row's name for good: the number it was first sold under, which
// the account's list of marks (claim_retention_mark) and every save that has
// claimed it know it by. A retune moves `level` and never `mark`. No row's
// level is another row's mark, so a number in the claim ledger can only mean
// one row (levelTrack.test.js).

export const LEVEL_TRACK = Object.freeze([
  { level: 2, mark: 2, coins: 40, packs: 0, line: 'You stayed for a second. Most only manage the one.' },
  { level: 3, mark: 3, coins: 0, packs: 1, line: 'A pack, for getting your trousers off without putting the pint down.' },
  { level: 5, mark: 5, coins: 80, packs: 0, line: 'The bouncer has stopped frisking you. He misses it.' },
  { level: 8, mark: 8, coins: 0, packs: 1, line: 'You have a tab now. One column is just noise complaints.' },
  { level: 9, mark: 15, coins: 0, packs: 2, line: 'Two packs. Hide one from whoever is in your bed.' },
  { level: 10, mark: 10, coins: 150, packs: 0, line: 'Third-date money. Wear the good underwear.' },
  { level: 11, mark: 20, coins: 250, packs: 0, line: 'Your usual, already poured. Your other usual, already upstairs.' },
  { level: 12, mark: 25, coins: 400, packs: 1, line: 'Too old for this, and still the last one out of the hot tub.' },
  { level: 13, mark: 35, coins: 0, packs: 2, line: 'The top shelf. Someone has to hold the ladder, and they always look up.' },
  { level: 14, mark: 50, coins: 800, packs: 1, line: 'The headboard went through the wall. The plasterer asked to shake your hand.' },
].map((row) => Object.freeze(row)));

/**
 * The level each level achievement asks for. The ids are the save's and the
 * titles' (titles.js), so they stay as they were when the goals were 10, 25
 * and 50; every word that states a level is written from this table.
 */
export const LEVEL_GOALS = Object.freeze({ level_10: 8, level_25: 12, level_50: 14 });

export const trackRow = (level) => LEVEL_TRACK.find((row) => row.level === level) || null;

/** The account's name for the row at `level`: its mark, not where it sits today. */
export const levelMark = (level) => `level_${trackRow(level)?.mark ?? level}`;

/** Whether a claim ledger holds this row, under its level or its mark. */
export const rowClaimed = (claimed, row) => (
  Array.isArray(claimed) && Boolean(row) && (claimed.includes(row.level) || claimed.includes(row.mark))
);

/**
 * A claim ledger as every reader expects it: each claimed row under both its
 * numbers. The screens ask by level. A tab still on an older bundle keeps only
 * the numbers it knows, which are the marks, so a claim written under the level
 * alone would be dropped there and open again here. Anything else is not a row.
 */
export const normalizeLevelClaims = (raw) => [...new Set(
  LEVEL_TRACK.filter((row) => rowClaimed(raw, row)).flatMap((row) => [row.level, row.mark]),
)];
