// What The Slate says (Player Stats). Two kinds of words, and they stay apart:
// the facts of a fight, plain and exact (fightWords, whenWords), and the
// House's remarks beside them, which carry the jokes and no numbers. Every
// remark is measured against its slot in slateLines.test.js.
//
// The House's voice: deadpan, no exclamation marks. A remark is picked from
// the fight itself (`seed`), never at random, so a render cannot change what
// the slate says.

import { LAST_CALL_HP } from '@/stores/gameStore';
import { PLAYER_MAX_HEALTH } from '@/lib/effects';
import { houseRuleById } from '@/lib/houseRules';
import { nightOf } from '@/lib/fightLog';

const pick = (pool, seed) => pool[Math.abs(Math.trunc(Number(seed) || 0)) % pool.length];

// ------------------------------------------------------------------ the names

// "Beat Chuck on Hard": the difficulty is a word a player already knows from
// Settings, so it is never dressed up.
export const DIFFICULTY_LABELS = Object.freeze({ easy: 'Easy', normal: 'Normal', hard: 'Hard' });
export const MODE_LABELS = Object.freeze({
  house: 'House fights',
  nightly: 'Nightly fight',
  ladder: 'Ladder',
  pub: 'Pub Brawl',
  practice: 'Practice',
});

export const SLATE_HEADINGS = Object.freeze({
  slate: 'The Slate',
  difficulty: 'How Hard You Like It',
  mode: 'Where You Do It',
  recent: 'Kiss and Tell',
});

// The plain line under each of those, which says what the figures are.
export const SPLIT_CAPTIONS = Object.freeze({
  difficulty: 'Win rate by difficulty',
  mode: 'Win rate by kind of fight',
});

// ------------------------------------------------- the House, on how it's going

export const FORM_LINE_MAX = 74;
export const FORM_LINES = Object.freeze({
  // Fewer than three fights on the slate.
  new: [
    'Early days. Nobody here judges a first time. Out loud.',
    'Only just got going. We will warm you up first.',
    'Still finding where everything goes. So was Chuck, once.',
  ],
  // Three or more wins running.
  hot: [
    'On a run. Chuck has asked for ice, and not for his drink.',
    'Deep in a run and still going. The bar has put a towel down.',
    'Unbeaten lately. Smug suits you. So does very little.',
    'Someone has been practising on their own. It shows.',
  ],
  // Three or more losses running.
  cold: [
    'A dry spell. They happen. Chuck is telling everyone about yours.',
    'Flat on your back again. At least the ceiling is nice.',
    'You keep coming back for more. We respect a kink.',
    'It has gone soft on you. A drink, a breath, then another go.',
  ],
  // Of the last ten: six or more won, four or fewer won, and the rest.
  good: [
    'Mostly on top. The stool is warm and the bear is smug.',
    'You finish what you start. The regulars have noticed.',
    'The house has stopped laughing and started watching.',
  ],
  poor: [
    'The house is mostly on top. It says you can swap any time.',
    'More losses than wins. Good thing you are pretty.',
    'A rough patch. Some of the regulars pay extra for those.',
  ],
  even: [
    'Half on top, half underneath. A switch, then.',
    'You give as good as you get. Neither of you can walk straight.',
    'Down the middle. The bed has a dip there.',
  ],
});

/** Which pool the slate reads from: the run first, then the last ten. */
export const formMood = ({ fights, run, tenWon, ten }) => {
  if (fights < 3) return 'new';
  if (run && run.run >= 3) return run.won ? 'hot' : 'cold';
  if (tenWon * 10 >= ten * 6) return 'good';
  if (tenWon * 10 <= ten * 4) return 'poor';
  return 'even';
};
export const formLine = (facts, seed) => pick(FORM_LINES[formMood(facts)], seed);

/** The run in plain words: "3 wins running", "Lost the last one". */
export const runWords = (run) => {
  if (!run) return null;
  if (run.run === 1) return run.won ? 'Won the last one' : 'Lost the last one';
  return `${run.run} ${run.won ? 'wins' : 'losses'} running`;
};

// ------------------------------------------------------------------- the bear

export const BEAR_LINE_MAX = 52;
export const BEAR_LINES = Object.freeze([
  'Does the heavy lifting. You do the pointing.',
  'Comes through. Loudly, and more than once.',
  'First one in, last one dressed.',
  'Good with its paws. References on request.',
]);
export const bearLine = (seed) => pick(BEAR_LINES, seed);
// While no fight has a bear to name.
export const NO_BEAR_LINE = 'No favourite yet. Play the field.';

// -------------------------------------------------------------- the empty slate

export const EMPTY_SLATE = Object.freeze({
  title: 'A clean slate',
  joke: 'It will not last. Nothing stays clean in here.',
  // Two plain lines: what goes up here, and, for a save that is older than the
  // slate, where the fights before it are counted.
  plain: 'Finish a fight and it goes up here: who won, how hard it was, and which bear did the damage.',
  go: 'Start a fight',
  older: 'Fights from before the slate went up are in the totals below.',
});

// ------------------------------------------------------------ one fight, plainly

const turnsWords = (n) => (n === 1 ? '1 turn' : `${n} turns`);

/**
 * What happened, in one plain sentence. Only what the row knows is said.
 * "Beat Chuck on Hard in 9 turns with 12 health left."
 */
export const fightWords = (row) => {
  const hard = DIFFICULTY_LABELS[row.d] ? ` on ${DIFFICULTY_LABELS[row.d]}` : '';
  const at = {
    house: { won: `Beat Chuck${hard}`, lost: `Lost to Chuck${hard}`, quit: `Gave up against Chuck${hard}` },
    nightly: { won: `Won the nightly fight${hard}`, lost: `Lost the nightly fight${hard}`, quit: `Gave up the nightly fight${hard}` },
    ladder: { won: 'Won a ladder fight', lost: 'Lost a ladder fight', quit: 'Gave up a ladder fight' },
    pub: { won: 'Won a Pub Brawl', lost: 'Lost a Pub Brawl', quit: 'Gave up a Pub Brawl' },
    practice: { won: `Won a practice hand${hard}`, lost: `Lost a practice hand${hard}`, quit: `Gave up a practice hand${hard}` },
  }[row.m] || { won: `Won a fight${hard}`, lost: `Lost a fight${hard}`, quit: `Gave up a fight${hard}` };
  const how = row.w ? at.won : row.q ? at.quit : at.lost;
  const when = row.n ? (row.q ? ` on turn ${row.n}` : ` in ${turnsWords(row.n)}`) : '';
  const left = row.h && (row.w || row.q) ? ` with ${row.h} health left` : '';
  return `${how}${when}${left}.`;
};

/** The rule a fight was played under, or null for the house's own. */
export const ruleWords = (row) => (row.r && houseRuleById(row.r).id === row.r ? houseRuleById(row.r).label : null);

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const dayWords = (at, now) => {
  if (sameDay(at, now)) return 'Today';
  if (sameDay(at, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return 'Yesterday';
  return at.toLocaleDateString(undefined, {
    weekday: 'short', day: 'numeric', month: 'short', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
};

/** When a fight ended, on the player's own clock: "Today, 21:40". */
export const whenWords = (seconds, now = new Date()) => {
  const at = new Date(seconds * 1000);
  return `${dayWords(at, now)}, ${at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
};

/**
 * A night's name, for the busiest one: "Fri 19 Dec". Told from the night it is
 * now, which is still last evening's until the bar shuts (nightOf).
 */
export const nightWords = (night, now = new Date()) => {
  const words = dayWords(night, nightOf(now.getTime() / 1000));
  return words === 'Today' ? 'Tonight' : words === 'Yesterday' ? 'Last night' : words;
};

// ------------------------------------------------------- the House, on one fight

export const ASIDE_MAX = 66;
export const FIGHT_ASIDES = Object.freeze({
  quit: ['Pulled out early. Responsible, but not how you win.', 'Left him hanging. He has asked us not to say which part.'],
  edge: ['Right on the edge the whole time, and still finished first.', 'Held on by a thread. The thread was underwear.'],
  full: ['Not a stitch out of place. We checked. Slowly.', 'Left as stuffed as you came in.'],
  quick: ['Over in minutes. He says that never happens.', 'Quick. Nobody even got their socks off.'],
  short: ['Done before the ice melted. It happens to plenty of bears.', 'Finished early. We did not see anything.'],
  long: ['An all-nighter. Everyone needed a sandwich after.', 'Went on for hours. Someone should have brought oil.'],
});
// A fight this short, or this long, is worth a word.
export const QUICK_TURNS = 5;
export const LONG_TURNS = 14;

/** What about this fight is worth a remark, or null. */
export const asideKind = (row) => {
  if (row.q) return 'quit';
  if (row.w && row.h !== undefined && row.h > 0 && row.h <= LAST_CALL_HP) return 'edge';
  if (row.w && row.h !== undefined && row.h >= PLAYER_MAX_HEALTH) return 'full';
  if (row.n && row.n <= QUICK_TURNS) return row.w ? 'quick' : 'short';
  if (row.n && row.n >= LONG_TURNS) return 'long';
  return null;
};

/**
 * The remarks for a list of fights, newest first: at most two, and never two
 * of a kind, so the list stays a list. A Map from the row to its remark.
 */
export const asidesFor = (rows, most = 2) => {
  const out = new Map();
  const used = new Set();
  for (const row of rows) {
    if (out.size >= most) break;
    const kind = asideKind(row);
    if (!kind || used.has(kind)) continue;
    used.add(kind);
    out.set(row, pick(FIGHT_ASIDES[kind], row.t));
  }
  return out;
};
