// The house's own printed voice: what the bar writes on the bill and says when
// the lights come up. Pure data and one picker, so every line can be measured
// against the slot it has to fit (houseLines.test.js holds the budgets) and the
// final copy can be dropped in here without touching the layout or the logic
// around it.
//
// The Tab (src/components/GameBoard/BarTab.jsx) prints these and the board's
// last call reads them. Chuck's own lines are in src/utils/teddyTalk.js and
// the result panel's headline and sub-line in src/utils/resultLines.js.
import { OPPONENT_NAME, QUIPS } from '@/utils/teddyTalk';

// One rotating line at the foot of the receipt. At 320px a receipt line holds
// about 32 characters of the receipt's type, so a footer runs to a second line
// there; the test caps each so it never needs a third.
// Chuck and dignity stay out of the footers: the panel above already carries
// him, and the lost-dignity joke is the result lines'. Plain jokes about the night, never about the player's wallet: the footer
// sits right under the coins the battle paid.
export const RECEIPT_FOOTERS = [
  'Tip the bartender. She heard the stall.',
  'Tip your bartender. She kept your shoe.',
  'Leave quietly. The neighbors have lawyers.',
  'Your cab driver knows. He will not say.',
  'Your server left in tears. We apologize.',
  'Hickeys sold separately. Regrets are free.',
  'Memories not guaranteed. Neither is the cab.',
  'Please do not text your ex from the table.',
  'Stains on this receipt are not our fault.',
  'Keep this receipt. Evidence is evidence.',
  'Not valid as proof you were here. Or sober.',
  'Itemized for your lawyer. And your ex.',
  'Blood is not a tip. — Mgmt.',
  'We saw everything. We said nothing. — Mgmt.',
  'The mop bucket is not a throne. — Mgmt.',
  'Please stop bleeding on the felt. — Mgmt.',
  'Stuffing in the sink again. Really. — Mgmt.',
  'The stall has a waiting list again.',
  'Lipstick on the rim. Not yours. Lucky.',
  'We comped the ice. Not the hickey.',
  'Please zip up before you sign.',
  'Hickeys are not a line item. Yet.',
];

/**
 * A line from a list, never the same one twice running (pass the last one
 * picked). The same rule as pickQuip, for the lines that are not Chuck's.
 * An empty or missing list gives null, so a bad key can never crash a screen.
 */
export const pickLine = (list, last = null) => {
  if (!Array.isArray(list) || list.length === 0) return null;
  const options = list.length > 1 ? list.filter((line) => line !== last) : list;
  return options[Math.floor(Math.random() * options.length)];
};

// Last call: the first time either side is down to LAST_CALL_HP, the house
// lights come up. The banner is a title-sized line on the felt, in the turn
// banner's place; the log line is the accessible record of the whole moment.
export const LAST_CALL_BANNER = 'Last call';

/**
 * The log line for it. `side` is who is down, 'player' or 'opponent', `hp`
 * what they have left and `name` the opponent's.
 */
export const lastCallLog = (side, hp, name = OPPONENT_NAME) =>
  `Last call. House lights up — ${side === 'player' ? "you're" : `${name}'s`} down to ${hp} HP.`;

// The table before its cards are on it. Plain, because there is nothing to
// play yet and the player has to know it: the plaque where the turn will be,
// the line under it when the deal is slow, and what the result panel says of a
// ladder fight whose locked deck this page cannot draw.
export const DEALING = {
  plaque: 'Shuffling the cards',
  slow: 'The bar is slow to answer. Your cards are on their way.',
  unbuilt: 'The deck would not lock. The fight is a loss. Reload before the next one.',
};

// The words on The Tab. Each row label sits on a receipt line with its figure
// and a dotted leader between; "title" is decoration (aria-hidden) and
// "header" is the receipt's header line, the name the result panel's rewards
// have always had.
const TAB_COPY_STATUS = 'STILL OPEN';
export const TAB_COPY = {
  title: 'THE TAB',
  header: 'Battle Rewards',
  cards: 'Cards played',
  damage: 'Damage dealt',
  healed: 'Healed',
  taken: 'Damage taken',
  // Shown only when that side actually took some. Short enough for one
  // receipt line beside the figure (houseLines.test.js, 16 characters).
  fatigueTaken: 'Fatigue taken',
  fatigueDealt: 'Fatigue dealt',
  xp: 'XP',
  coins: 'Coins',
  chuck: `${OPPONENT_NAME.toUpperCase()}'S TAB`,
  chuckStatus: TAB_COPY_STATUS,
  // What a screen reader hears for Chuck's bill: built from the visible status
  // so the two cannot drift apart.
  chuckSpoken: (figure) => `${figure} damage, ${TAB_COPY_STATUS.toLowerCase()}`,
};

// The board's recurring lines, in the House's voice, as lists the board picks
// from (pickLine) when the moment comes: a turn banner is picked once per
// banner, the thinking line once per Chuck turn, a log line once as it is
// written, never while rendering. The first line of each list is the one the
// board shipped with; the rest are the copy deck's. Every variant keeps the
// facts of the shipped line (whose turn it is, which card, the damage and the
// HP left): only the voice around them varies.
//
// `{card}`, `{attacker}`, `{target}`, `{dmg}` and `{hp}` are filled by
// fillLine. Chuck's pools are in teddyTalk.js; the result panel's in
// resultLines.js.
export const BOARD_LINES = {
  // Decorative, 1.3 s, aria-hidden. 13 characters is what the banner holds on
  // the felt at 320px (houseLines.test.js).
  bannerPlayer: ['Your turn', "You're up", 'Your shot', 'Your swing', 'Play dirty', 'Get filthy'],
  bannerChuck: [`${OPPONENT_NAME}'s turn`, `${OPPONENT_NAME}'s up`, `${OPPONENT_NAME} swings`, `${OPPONENT_NAME}'s shot`, `${OPPONENT_NAME} leers`, `${OPPONENT_NAME} grins`],
  // The row under the table on Chuck's turn (text-xs italic, aria-hidden).
  thinking: [
    `${OPPONENT_NAME} is making his move…`,
    `${OPPONENT_NAME} is making a terrible decision…`,
    `${OPPONENT_NAME} is finishing his drink first…`,
    `${OPPONENT_NAME} is reading his cards upside down…`,
    `${OPPONENT_NAME} is consulting his liver…`,
    `${OPPONENT_NAME} is cheating, probably…`,
    `${OPPONENT_NAME} is checking his pockets for a plan…`,
    `${OPPONENT_NAME} is trying to remember the rules…`,
    `${OPPONENT_NAME} is adjusting his fly…`,
    `${OPPONENT_NAME} is loose already…`,
  ],
  // The log, which a screen reader reads out. The first turn's "Your turn.
  // Make it hurt." is not in these: it is pinned and it opens the game.
  yourTurn: [
    'Your turn. Get him.',
    `Your turn. ${OPPONENT_NAME} is still talking.`,
    'Your turn. The bar is on your side. Quietly.',
    'Your turn. The bartender is pretending not to watch.',
    "Your turn. He's still standing. Fix that.",
    'Your turn. Mind the fly.',
    'Your turn. Make it filthy.',
  ],
  chuckTurn: [
    `${OPPONENT_NAME}'s turn. Brace your beans.`,
    `${OPPONENT_NAME}'s turn. Hide your drink.`,
    `${OPPONENT_NAME}'s turn. He's had four. He says two.`,
    `${OPPONENT_NAME}'s turn. He has a plan. It's a bad one.`,
    `${OPPONENT_NAME}'s turn. Somebody count the exits.`,
    `${OPPONENT_NAME}'s turn. Somebody hide the good bottles.`,
    `${OPPONENT_NAME}'s turn. Hide the whiskey.`,
    `${OPPONENT_NAME}'s turn. Zip something.`,
  ],
  endTurn: [
    'Ending turn...',
    `Ending turn. Your move, ${OPPONENT_NAME}.`,
    'Ending turn. Hands to yourself.',
    'Ending turn. Passing the bottle.',
    'Ending turn. Zip up.',
    'Ending turn. Hands off the felt.',
  ],
  // {card} stays early in each line so the phone ticker's single-line cut
  // keeps the name. Chuck's side only.
  chuckPlays: [
    `${OPPONENT_NAME} slammed down {card}`,
    `${OPPONENT_NAME} dragged in {card}`,
    `${OPPONENT_NAME} threw {card} on the felt`,
    `${OPPONENT_NAME} wheeled in {card}`,
    `${OPPONENT_NAME} pulled {card} out of his coat`,
    `${OPPONENT_NAME} sent in {card}. Nobody asked.`,
    `${OPPONENT_NAME} slid in {card}`,
    `${OPPONENT_NAME} unzipped {card}`,
  ],
  // Chuck's creature hitting yours / your face. Only the verb is voiced.
  oppHit: [
    '{attacker} roughed up {target} for {dmg} ({hp} HP left)',
    '{attacker} worked {target} over for {dmg} ({hp} HP left)',
    '{attacker} slapped {target} around for {dmg} ({hp} HP left)',
    '{attacker} leaned on {target} for {dmg} ({hp} HP left)',
    '{attacker} worked {target} over, filthy, for {dmg} ({hp} HP left)',
  ],
  oppFace: [
    '{attacker} socked you right in the face for {dmg}!',
    '{attacker} clocked you right in the face for {dmg}!',
    '{attacker} popped you right in the face for {dmg}!',
    '{attacker} kissed you with a fist for {dmg}!',
  ],
  // Every variant keeps the "You conceded" prefix the specs find it by.
  conceded: [
    `You conceded. ${OPPONENT_NAME} is doing a little dance.`,
    `You conceded. ${OPPONENT_NAME} is dancing on the pool table. Pants optional.`,
    `You conceded. ${OPPONENT_NAME} is doing a little dance. Nobody asked for the hips.`,
    `You conceded. ${OPPONENT_NAME} is accepting congratulations from a plant.`,
    `You conceded. ${OPPONENT_NAME} is keeping the room key.`,
  ],
};

// The lines of a list that name nobody across the table: no Chuck, and no "he"
// with only Chuck to be. They are as true of anyone else.
const ABOUT_CHUCK = new RegExp(`\\b(${OPPONENT_NAME}|he|him|his)\\b`, 'i');
export const notAboutChuck = (lines) => lines.filter((line) => !ABOUT_CHUCK.test(line));

// The same lists for a ladder fight, which is against a rival's saved deck.
// `{rival}` is the rival's name, up to 24 characters of it, and the slots too
// narrow for one leave it out. Chuck is not at that table, and neither is the
// rival, so the jokes are the deck's.
export const RIVAL_LINES = {
  ...BOARD_LINES,
  bannerChuck: ['Their turn', "They're up", 'Their shot', 'Their swing'],
  thinking: [
    'The deck is making its move…',
    'The deck is making a terrible decision…',
    'The deck is reading you upside down…',
    'The deck is still warm, and thinking…',
    'The deck is cheating, probably…',
    'The deck is loose already…',
  ],
  yourTurn: [...notAboutChuck(BOARD_LINES.yourTurn), 'Your turn. {rival} is not here to stop you.'],
  chuckTurn: [
    "{rival}'s turn. Brace your beans.",
    "{rival}'s turn. Hide your drink.",
    "{rival}'s turn. Somebody count the exits.",
    "{rival}'s turn. Somebody hide the good bottles.",
    "{rival}'s turn. The deck knows what it is doing.",
    "{rival}'s turn. Zip something.",
  ],
  endTurn: [...notAboutChuck(BOARD_LINES.endTurn), 'Ending turn. Your move, {rival}.'],
  chuckPlays: [
    '{rival} slammed down {card}',
    '{rival} dragged in {card}',
    '{rival} threw {card} on the felt',
    '{rival} wheeled in {card}',
    '{rival} sent in {card}. Nobody asked.',
    '{rival} slid in {card}',
    '{rival} unzipped {card}',
  ],
  conceded: [
    'You conceded. {rival} was not even here.',
    'You conceded. The deck is doing a little dance.',
    'You conceded. The deck is accepting congratulations from a plant.',
    'You conceded. {rival} is keeping the room key.',
  ],
};

// What the Trash Talk emote says in one: everything it knows that is not to
// Chuck's face.
export const RIVAL_EMOTES = notAboutChuck(QUIPS.playerEmote);

/** Fill a board line's slots ({card}, {attacker}, {target}, {rival}). A slot with no value stays as written. */
export const fillLine = (template, values = {}) =>
  template.replace(/\{(\w+)\}/g, (whole, key) => (key in values ? String(values[key]) : whole));

// The unplayable-move toasts' titles are in battleUtils.js and GameBoard.jsx
// beside the rule they answer; the result panel's upsell sits above its button.

// A line of the House's under the plain question in the leave dialog: one for
// the menu's "Leave this battle?" and one for Concede. Decorative and
// aria-hidden, a sibling of the dialog's body (the body, the title and both
// buttons stay literal). Cut first if the dialog gets tall on a short phone.
export const LEAVE_ASIDE = {
  leave: `Your seat stays warm. ${OPPONENT_NAME} will sit in it.`,
  concede: `${OPPONENT_NAME} will tell everyone he won. He'll be right.`,
};

// The same pair in a ladder fight, where there is only a deck to do it.
export const RIVAL_LEAVE_ASIDE = {
  leave: 'Your stool stays warm. The deck stays warmer.',
  concede: 'The deck will not gloat. It is a deck.',
};

// The leave dialog's body, under its question: what giving up costs. Plain,
// as a confirmation must be (the aside carries the joke). It names every
// streak this loss ends: the win streak, and in a Nightly the nightly streak,
// the one that pays card packs (src/lib/dailyFight.js), so the streak the
// menu said was on the line is the one the question names. Leaving, it says
// where the player goes: the menu, or for a practice hand (a guest's, drawn
// while there is no session) the sign-in screen. Parts rather than one
// string, so the dialog can set each streak in brass (`streak: true`).
//
// `stranded` is a battle whose save another account has taken over since the
// deal. The board books it for nobody, so it says that, and names no streak:
// the ones at hand are the other account's.
//
// `won` is a fight the server dealt that is won already, with Chuck's last
// turn still being shown. Leaving books that win, so it says that and names no
// streak: none ends. One already lost needs no line of its own.
export const leaveBody = ({
  leaving = false, practice = false, stranded = false, won = false, winStreak = 0, nightlyStreak = 0,
} = {}) => {
  const where = { text: practice ? ' You’ll go back to the sign-in screen.' : ' You’ll go back to the menu.' };
  if (stranded) {
    return [{ text: 'Another account has signed in on this device, so this battle counts for nobody.' }, where];
  }
  if (won) return [{ text: 'You have already won this one, so it counts as a win.' }, where];
  const streaks = [
    winStreak > 0 && `${winStreak}-win streak`,
    nightlyStreak > 0 && `${nightlyStreak}-night Nightly streak`,
  ].filter(Boolean);
  const parts = [];
  if (streaks.length === 0) {
    parts.push({ text: 'It counts as a loss.' });
  } else {
    parts.push({ text: 'It counts as a loss, and your ' });
    streaks.forEach((text, i) => {
      if (i > 0) parts.push({ text: ' and your ' });
      parts.push({ text, streak: true });
    });
    parts.push({ text: streaks.length > 1 ? ' end here.' : ' ends here.' });
  }
  if (leaving) parts.push(where);
  return parts;
};
