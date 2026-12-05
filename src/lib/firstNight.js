// The three things a new account still has to do, once the tutorial has
// closed. Derived from the save that already exists (a fight, a login claim,
// a pack open), so it does not add a field the cloud save would have to
// carry. It goes away once all three are done, or once this is clearly not
// night one: three fights, or level 3, is a regular.

import { nextCoinPack } from './packSources';

const whole = (value) => Math.max(0, Math.floor(Number(value) || 0));

const packNote = (coins) => {
  const coin = nextCoinPack(coins);
  if (coin && coin.short === 0) return 'You have the coins. Gems do not buy a better card.';
  return 'Win fights for the coins. Gems do not buy a better card.';
};

/**
 * The checklist, or null when it should not be on the menu.
 * Each step is a label (the button), a note, and whether it is already done.
 */
export const firstNightSteps = (state = {}) => {
  if (!state.tutorialCompleted) return null;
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
      note: packNote(state.coins),
      doneLabel: 'A pack is open.',
    },
  ];
  if (steps.every((step) => step.done)) return null;
  return steps;
};
