import { whenWords } from '../slateLines.js';

// The nights on a player's file, as Player Stats lists them. Every fight adds
// one, most of them against Chuck, so the two names are not enough to tell a
// row by: each says what kind of fight it was, when, and whether it is kept.

const KIND_LABELS = { pvp: 'Pub Brawl', ghost: 'Ladder fight', house: 'House fight' };

// A Pub Brawl is on both players' lists, and the star and the share on it are
// the first seat's: the other cannot undo either, so theirs shows neither. A
// database from before 20261228160000 does not say whose a row is.
const isStarred = (row) => Boolean(row.starred) && row.mine !== false;
const isShared = (row) => (row.privacy === 'friends' || row.privacy === 'public') && row.mine !== false;

/**
 * Every night the bar sent, the starred and shared ones first: they are the
 * ones the bar holds for the player however old they get, and this list is the
 * only way back to one, to unstar it or stop sharing it. Each part stays newest
 * first, as it came.
 */
export function listedNights(rows) {
  const kept = (row) => isStarred(row) || isShared(row);
  return [...rows.filter(kept), ...rows.filter((row) => !kept(row))];
}

/** "House fight · Today, 21:40 · Starred, shared". What a row lacks is left out. */
export function nightNote(row, now) {
  const at = Date.parse(row.created_at);
  const marks = [isStarred(row) && 'starred', isShared(row) && 'shared'].filter(Boolean).join(', ');
  return [
    KIND_LABELS[row.kind],
    Number.isFinite(at) && whenWords(at / 1000, now),
    marks && marks[0].toUpperCase() + marks.slice(1),
  ].filter(Boolean).join(' · ');
}
