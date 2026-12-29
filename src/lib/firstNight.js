// The three things a new account still has to do, once the tutorial is no
// longer due (finished, or a fight already sat: a guest who played a practice
// hand or two and then signed up). Derived from the save that already exists
// (a fight, a login claim, a pack open), so it does not add a field the cloud
// save would have to carry. It goes away once all three are done, or once
// this is clearly not night one: three fights, or level 3, is a regular.
// That rule holds for a guest too: one who sat three practice hands before
// signing up gets neither the tutorial by itself nor this list, only the
// menu's help button. A known gap, accepted: they have met the table.

import { nextCoinPack } from './packSources';

// The panel's own lines. The steps below are the rest of the table.
// Title is one line of the heading; the line under it may wrap once at 320.
export const FIRST_NIGHT_TITLE_MAX = 18;
export const FIRST_NIGHT_LINE_MAX = 52;
export const FIRST_NIGHT_COPY = Object.freeze({
  title: 'First night',
  line: 'Three things. Then the house knows your name.',
});

const whole = (value) => Math.max(0, Math.floor(Number(value) || 0));

// A pack already on the shelf is the one to open: the coins are for a player
// who has none.
const packNote = (state) => {
  const held = whole(state.cardPacks) + whole(state.premiumPacks) + whole(state.legendaryPacks);
  if (held > 0) return held === 1 ? 'You have one. Get its top off.' : `You have ${held}. Get the top off one.`;
  const coin = nextCoinPack(state.coins);
  if (coin && coin.short === 0) return 'You have the coins. Gems do not buy a better card.';
  return 'Win fights for the coins. Gems do not buy a better card.';
};

/**
 * Whether the menu should open the nine-step tutorial by itself: never
 * finished, and no fight sat yet. A player who has sat one has met the table
 * (a practice hand before sign-up, or Battle tapped before the tutorial
 * opened); the menu's help button still opens it. The same rule as Chuck's
 * first-night aside (chuckTips.js).
 */
export const tutorialDue = ({ tutorialCompleted, totalBattles } = {}) => !tutorialCompleted && whole(totalBattles) === 0;

/**
 * The checklist, or null when it should not be on the menu.
 * Each step is a label (the button), a note, and whether it is already done.
 */
export const firstNightSteps = (state = {}) => {
  if (tutorialDue(state)) return null;
  const battles = whole(state.totalBattles);
  const opens = whole(state.packOpens);
  const level = Math.max(1, whole(state.level) || 1);
  if (battles >= 3 || level > 2) return null;
  const steps = [
    {
      id: 'fight',
      done: battles >= 1,
      label: 'Sit one fight',
      note: 'Chuck is already mouthing off.',
      doneLabel: 'One fight sat.',
    },
    {
      id: 'stool',
      done: Boolean(state.lastLoginDate),
      label: 'Take the stool',
      note: 'The gift up top. It keeps the streak.',
      doneLabel: 'The stool is taken.',
    },
    {
      id: 'pack',
      done: opens >= 1,
      label: 'Open one pack',
      note: packNote(state),
      doneLabel: 'A pack is open.',
    },
  ];
  if (steps.every((step) => step.done)) return null;
  return steps;
};
