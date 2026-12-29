// The result panel's last word before Play Again: the nearest thing one more
// fight earns (oneMore.js picks which), and the nudge to the Shop under it.
// The House's voice: deadpan, no exclamation marks, no capitals for shouting.
// Every line is measured against its slot in oneMoreLines.test.js, which
// builds each one from the live challenge pools and bonus table.

// The one-more line's slot is the result panel's text column on a 320px
// screen (246px of 14px semibold on a 20px line, measured in Chromium). The
// shipped bonus lines take three lines of it, and a line ONE_MORE_MAX
// characters long must take no more: e2e/responsive.spec.js draws one there
// and counts.
export const ONE_MORE_LINES = 3;
/** The longest a one-more line may run, in characters. */
export const ONE_MORE_MAX = 84;

const count = (n) => Number(n).toLocaleString();

export const ONE_MORE = Object.freeze({
  // A count quest one fight moves: wins, or fights won or lost.
  near: ({ left, unit, name, reward }) => `${count(left)} ${unit}${left === 1 ? '' : 's'} from ${name}: ${reward}.`,
  // Quests a fight cannot promise to finish, so they are an amount to go.
  damage: ({ left, name, reward }) => `${count(left)} damage to go on ${name}: ${reward}.`,
  cards: ({ left, name, reward }) => `${count(left)} ${left === 1 ? 'card' : 'cards'} to go on ${name}: ${reward}.`,
  // `gems` and `coins` arrive in words (rewardWords).
  bonus: ({ period, gems, coins }) => `Every ${period} challenge is done. The bonus is waiting: ${gems} and ${coins}.`,
  claim: ({ n }) => (n === 1
    ? 'A challenge reward is waiting in Challenges.'
    : `${count(n)} challenge rewards are waiting in Challenges.`),
  streak: ({ win, loss }) => `Next win pays ${count(win)} coins. A loss pays ${count(loss)} and ends the run.`,
});

/** Challenges' way straight to a fight. */
export const ONE_MORE_FIGHT = 'Take a fight';

// The Shop nudge's slot is its box on the result panel on a 320px screen
// (222px of 14px text on a 20px line, measured in Chromium). Every line
// below, and one NUDGE_MAX characters long, must take no more than
// NUDGE_LINES of it: e2e/responsive.spec.js draws each there and counts. The
// shipped gem line (93 characters) takes three. Fonts wrap differently by
// platform: a 120-character budget fitted in four lines on Windows and took
// five in Linux Chromium (roughly what an Android phone draws), so the budget
// is 108 and the closed-till line is 99.
export const NUDGE_LINES = 4;
/** The longest a Shop nudge may run, in characters. */
export const NUDGE_MAX = 108;

// The nudge to the Shop for a player out of coin packs or low on gems. The gem
// line depends on the till: while no payment provider is set the gem shop
// cannot sell, and its Buy Gems tab lists where free gems still are
// (gemSources), so the line says that instead of an open shop. Neither says
// "till": on a ladder result the line under the nudge uses it for the fight's
// payout. That result is a rival's deck's, and Chuck was not there to say it.
export const RESULT_NUDGE = Object.freeze({
  packs: 'Out of packs. The Shop keeps a few under the counter. Ask nicely.',
  gemsOpen: 'Low on gems. The Shop is open all night. Chuck says broke is a personality. Chuck would know.',
  gemsClosed: 'Low on gems. The Shop lists free ones for now. Chuck says broke is a personality. Chuck would know.',
  ladderOpen: 'Low on gems. The Shop is open all night. The deck says broke is a personality. The deck never tips.',
  ladderClosed: 'Low on gems. The Shop lists free ones for now. The deck says broke is a personality. The deck never tips.',
});
