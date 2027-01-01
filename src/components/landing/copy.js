// Every word and figure on the front page below its title (the title, the
// button and the small print are LANDING in src/lib/publicCopy.js, which the
// entry chunk carries).
//
// Two rules. It has to be fit for a search result: suggestive, never explicit.
// And nothing here is a guess: landing.test.js works each figure out again
// from the card list, the house engine and the turn rules, so a retuned game
// fails the build until this page is retuned with it.

/** The three regulars on the table. Real cards, with their real numbers. */
export const CAST = Object.freeze({
  // Chuck's. Normal lends his crew a point of attack, so Hank hits for one
  // more here than his card says.
  hank: Object.freeze({ who: 'hank', id: 22, name: 'Hungover Hank', rarity: 'uncommon', cost: 3, attack: 4, health: 3 }),
  // Yours.
  walt: Object.freeze({ who: 'walt', id: 82, name: 'Whiskey-Sour Walt', rarity: 'common', cost: 2, attack: 3, health: 2 }),
  lana: Object.freeze({ who: 'lana', id: 89, name: 'Last-Call Lana', rarity: 'epic', cost: 5, attack: 5, health: 3 }),
});

/**
 * The fight on the felt, as it goes round: Walt clears Hank off the table,
 * Lana gets to Chuck, Chuck drinks the damage back (the five that Emergency
 * Fluff Job restores) and finds another Hank. It ends where it began.
 */
export const FIGHT = Object.freeze({
  chuckHealth: 36,
  playerHealth: 30,
  drink: 5,
  opener: 'SIT DOWN. LOSE SOMETHING.',
  hit: 'OW. THAT WAS MY GOOD SIDE.',
  twin: 'HANK HAS A TWIN. ALSO HUNGOVER.',
  yours: 'Your move',
  his: 'Chuck’s move',
  caption: 'Drawn for decency. The rest is behind the door.',
  pause: 'Pause the fight',
  play: 'Carry on fighting',
});

/** What a screen reader is told instead of the picture. */
export const FIGHT_WORDS =
  `A fight on a card table. Chuck, a smug bear in a barman’s shirt, has ${FIGHT.chuckHealth} health and one card down, ${CAST.hank.name}. ` +
  `You have ${FIGHT.playerHealth} health and two, ${CAST.walt.name} and ${CAST.lana.name}.`;

export const STEPS_TITLE = 'How a fight goes';
export const STEPS = Object.freeze([
  Object.freeze({
    id: 'play',
    title: 'Get a bear on the table',
    text: 'Cards cost energy. You start on 3 and the pour gets bigger as the night goes on, up to 10. Most bears need a turn to find their feet.',
  }),
  Object.freeze({
    id: 'swing',
    title: 'Go through his friends',
    text: 'Pick one of yours, then one of his. Out of health, off the table. While he has a bear standing in the way, you do not get to touch Chuck.',
  }),
  Object.freeze({
    id: 'finish',
    title: 'Finish Chuck off',
    text: 'You have 30 health. He has 25, 36 or 40, depending on how hard you asked for it. First to nothing pays the tab.',
  }),
]);

export const BOX_TITLE = 'What’s in the box';
export const BOX = Object.freeze([
  Object.freeze({ id: 'cards', figure: '153', label: 'cards', text: 'Grown bears, dirty tricks and traps, not one of them house-trained. Ten only come out at Christmas.' }),
  Object.freeze({ id: 'hard', figure: '3', label: 'ways to have Chuck', text: 'Easy, Normal and Hard. He has already made the joke.' }),
  Object.freeze({ id: 'nightly', figure: '1', label: 'new fight a night', text: 'The Nightly. Everybody gets the same one, so nobody can say theirs was bigger.' }),
  Object.freeze({ id: 'pub', figure: '2', label: 'seats in a Pub Brawl', text: 'You and a stranger, live and rated. Nobody has to call the next day.' }),
  Object.freeze({ id: 'download', figure: '0', label: 'downloads', text: 'It runs in the tab you already have open. Close it before anyone walks in.' }),
  Object.freeze({ id: 'free', figure: '$0', label: 'to play', text: 'You can sit down for a hand before you sign up. Gems are optional, and cost real money when the shop sells them.' }),
]);

export const CLOSING = Object.freeze({
  sign: 'Open late',
  enter: 'Sit a hand. Check the door.',
});

// What each slot has room for, measured at 320px in e2e/public-meta.spec.js
// and counted in landing.test.js.
export const BUDGET = Object.freeze({
  bubble: 34,
  caption: 50,
  stepTitle: 26,
  stepText: 150,
  boxLabel: 22,
  boxText: 116,
  enter: 32,
});
