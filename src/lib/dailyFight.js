// Tonight's fight. One seeded sitting per local calendar day: the same
// modifier and the same crew for everyone, the date taken from the player's
// own clock. The rules line is plain. The name and the flavour are the bar.
// No import of the card catalog: the store imports this module, and the
// catalog lives in the store.

export const localDateKey = (date = new Date()) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export const previousLocalDate = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() - 1);
  return localDateKey(date);
};

const hashKey = (key) => {
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return h >>> 0;
};

// The turn Last Call's fatigue starts on. This one line is the night: its
// name, its flavour, its rule, the poster's figures and the fight all read it.
// At 8 the ten-card decks of Normal and Hard had run dry first, so the night
// changed nothing there. Put 8 back and it is the night it was. Once version 3
// deals fights for players, another turn is another engine version: the server
// replays a fight on the copy of this line it was deployed with.
export const LAST_CALL_TURN = 5;

// House engines 1 and 2 (houseEngine.js) were dealt with the night at eight. A
// deal locked on one of them still plays it, and is described as it plays.
const LAST_CALL_BEFORE = 8;
const LAST_CALL_ENGINE = 3;

const HOURS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];

const lastCallAt = (turn) => ({
  name: `Last Call at ${HOURS[turn - 1]}`,
  flavour: `The lights come up on turn ${turn}, finished or not.`,
  rules: `From turn ${turn}, both sides take fatigue at the start of the turn.`,
  fatigueFromTurn: turn,
});

// Names and flavour are the joke. `rules` is what the fight actually does.
export const MODIFIERS = Object.freeze([
  {
    id: 'open-bar',
    name: 'Open Bar',
    flavour: 'First round is on the house. The second one bills your ex.',
    rules: 'Both sides have 1 extra energy on their first turn.',
    extraEnergy: 1,
  },
  {
    id: 'last-call',
    ...lastCallAt(LAST_CALL_TURN),
  },
  {
    id: 'short-pour',
    name: 'Short Pour',
    flavour: 'Smaller than advertised. He swears it is the glass.',
    rules: 'Both sides start at 25 health.',
    startingHealth: 25,
  },
  {
    id: 'shaved-dice',
    name: 'Shaved Dice',
    flavour: 'Chuck shaved them himself. He would like you to feel how smooth.',
    rules: "Chuck's creatures have +1 attack.",
    opponentAttack: 1,
  },
  {
    id: 'happy-ending',
    name: 'Happy Ending',
    flavour: 'The masseuse clocks out early. So does everyone on the table.',
    rules: 'Both sides have 1 extra energy on their first turn.',
    extraEnergy: 1,
  },
  {
    id: 'two-for-one',
    name: 'Two for One',
    flavour: 'Half the price, twice the laundry, and both of them snore.',
    rules: 'Both sides start at 25 health.',
    startingHealth: 25,
  },
  {
    id: 'one-last-round',
    name: 'One Last Round',
    flavour: 'He is up for it one more time. Nobody is more surprised than Chuck.',
    rules: "Chuck's creatures have +1 attack.",
    opponentAttack: 1,
  },
]);

/**
 * A night as one house engine plays it, in the words that are true of it.
 * `modifier` is a row of MODIFIERS, or null. Every other night, and every night
 * on the live engine, is the row itself.
 */
export const nightOn = (modifier, engine) => (
  modifier?.id === 'last-call' && engine < LAST_CALL_ENGINE
    ? { ...modifier, ...lastCallAt(LAST_CALL_BEFORE) }
    : modifier
);

/**
 * Whether a locked deal plays its night the way this page's poster describes
 * it. Only a server older than the page answers false.
 */
export const nightAsPosted = (deal) => {
  const posted = deal?.modifier ? MODIFIERS.find((row) => row.id === deal.modifier) : null;
  return !posted || nightOn(posted, deal.engine ?? 1).fatigueFromTurn === posted.fatigueFromTurn;
};

// The card list is the fight. Order is shuffled with the day's seed inside
// the deal, so the opener moves and the crew does not.
export const CREWS = Object.freeze([
  { id: 'wingmen', name: 'The Wrong-Number Wingmen', cards: [4, 2, 1, 6, 50, 52, 7, 30] },
  { id: 'door', name: 'The Door Staff', cards: [56, 6, 54, 20, 63, 8, 33, 40] },
  { id: 'royals', name: 'The Disgraced', cards: [16, 14, 18, 66, 67, 64, 60, 43] },
  { id: 'closing', name: 'The Closing Shift', cards: [69, 21, 68, 65, 62, 61, 34, 41] },
  { id: 'hendo', name: 'The Hen Do', cards: ['hd-sash', 'hd-veil', 'hd-chorus', 'hd-shot', 'hd-lap', 'hd-bree', 'hd-honour', 'hd-petra'] },
  { id: 'chuck', name: "Chuck's Own", cards: ['ck-chuck', 'ck-closing', 'ck-offduty', 'ck-rita', 'ck-tabitha', 'ck-last-orders', 'ck-top-up', 'ck-quiet-word'] },
]);

export const dailyFightFor = (date = new Date(), seasonCrew = null) => {
  const key = localDateKey(date);
  const h = hashKey(key);
  const modifier = MODIFIERS[h % MODIFIERS.length];
  const crew = seasonCrew?.cards?.length ? seasonCrew : CREWS[(h >>> 8) % CREWS.length];
  return { key, modifier, crew };
};

export const resolveCrew = (crew, cards) =>
  crew.cards.map((id) => cards.find((card) => card.id === id || card.ladderId === id)).filter(Boolean);

/** True when this turn owes a fatigue tick: the deck is empty, or the night's clock has started. One tick, not both. */
export const shouldFatigue = ({ deckEmpty, turn, fatigueFromTurn }) =>
  deckEmpty || (Number.isFinite(fatigueFromTurn) && turn >= fatigueFromTurn);

// The Nightly share link's flag (?nightly). App's address effect opens
// tonight's briefing for a signed-in player who follows one. Here, on the
// boot path already, so App's import adds nothing to it.
export const NIGHTLY_PARAM = 'nightly';

// What the nightly streak pays. This table is the only place to retune it.
// The packs are ordinary card packs, granted like the bar crawl's and the
// catch-up's: what is inside one is PACK_ODDS's business, and nothing here
// touches the odds.
export const NIGHTLY_MILESTONES = Object.freeze([
  Object.freeze({ night: 3, packs: 1 }),
  Object.freeze({ night: 7, packs: 2 }),
]);
// Past the table's last night, every multiple of `every` pays: 14, 21, 28...
export const NIGHTLY_EVERY = Object.freeze({ every: 7, packs: 2 });

// Budgets for the nightly copy, in characters: the menu tile's badge, the
// result panel's line and the briefing's next-payout line.
export const NIGHTLY_BADGE_MAX = 14;
export const NIGHTLY_LINE_MAX = 80;
export const NIGHTLY_NEXT_MAX = 48;

const whole = (n) => Math.max(0, Math.floor(Number(n) || 0));
const lastTableNight = () => NIGHTLY_MILESTONES[NIGHTLY_MILESTONES.length - 1].night;

/** What reaching `streak` nights running pays, as { night, packs }, or null when that night pays nothing. */
export const nightlyMilestone = (streak) => {
  const n = whole(streak);
  const row = NIGHTLY_MILESTONES.find((m) => m.night === n);
  if (row) return { night: row.night, packs: row.packs };
  if (n > lastTableNight() && n % NIGHTLY_EVERY.every === 0) return { night: n, packs: NIGHTLY_EVERY.packs };
  return null;
};

/** The first paying night after `streak`, as { night, packs, left }. `left` is always 1 or more. */
export const nextNightlyMilestone = (streak) => {
  const n = whole(streak);
  const row = NIGHTLY_MILESTONES.find((m) => m.night > n);
  if (row) return { night: row.night, packs: row.packs, left: row.night - n };
  const { every, packs } = NIGHTLY_EVERY;
  const night = (Math.floor(n / every) + 1) * every;
  return { night, packs, left: night - n };
};

/**
 * The streak a win tonight would build on. Booked tonight: the streak on a
 * win, 0 on a loss. A win last night is still alive. Anything older is dead:
 * nextDailyRecord restarts it at 1, so it reads 0 here.
 */
export const liveNightlyStreak = (record = {}, tonightKey) => {
  if (typeof tonightKey !== 'string' || !tonightKey) return 0;
  const streak = whole(record?.dailyStreak);
  if (record?.dailyKey === tonightKey) return record.dailyResult === 'win' ? streak : 0;
  if (record?.dailyKey === previousLocalDate(tonightKey) && record?.dailyResult === 'win') return streak;
  return 0;
};

export const packWords = (n) => (n === 1 ? 'a card pack' : `${n} card packs`);

/** The briefing's line: the next payout and how many wins are left to it. */
export const nightlyNextLine = (record, tonightKey) => {
  const { night, packs, left } = nextNightlyMilestone(liveNightlyStreak(record, tonightKey));
  return `Win ${night} nights running: ${packWords(packs)}. ${left} to go.`;
};

// The open night's badge: the streak a win tonight would carry on. "N on the
// line" fits the badge up to 99 nights; a longer run says "N at stake", and
// one too long even for that (a hand-edited save) just "On the line".
const onTheLine = (live) => [`${live} on the line`, `${live} at stake`, 'On the line']
  .find((badge) => badge.length <= NIGHTLY_BADGE_MAX);

/**
 * What the menu badge and the result panel say about tonight. A win keeps
 * the streak in view, and names the packs when this win paid them (`paid` is
 * what recordDailyResult returned, never re-derived from the streak: a
 * player already past a milestone was not paid for it). A loss says when to
 * come back (Tomorrow, not "Sat", which read as a weekday) and what a fresh
 * run pays. An open night badges the streak a win tonight would carry on,
 * or just Open. No exclamation marks.
 */
export const nightlyReturn = (record = {}, tonightKey, { paid = null } = {}) => {
  const booked = tonightKey && record?.dailyKey === tonightKey ? record?.dailyResult : null;
  if (booked === 'win') {
    const n = whole(record.dailyStreak);
    let line;
    if (paid) line = `Streak ${n}. The house sends ${packWords(paid.packs)}.`;
    else if (n > 1) line = `Streak ${n}. The seat is cold until tomorrow.`;
    else line = 'Tonight is on the books. The seat is cold until tomorrow.';
    return { badge: `${n} streak`, line };
  }
  if (booked === 'loss') {
    const m = nextNightlyMilestone(0);
    return {
      badge: 'Tomorrow',
      line: `You sat tonight. Come back tomorrow. Win ${m.night} nights running for ${packWords(m.packs)}.`,
    };
  }
  const live = liveNightlyStreak(record, tonightKey);
  return { badge: live > 0 ? onTheLine(live) : 'Open', line: null };
};

/**
 * The save patch for one sitting, or null when tonight is already on the books.
 * A win continues the streak only when yesterday was also a win. A missed day
 * starts it over. A loss zeroes it.
 */
export const nextDailyRecord = (state, won, key) => {
  if (!key || (state?.dailyKey === key && state?.dailyResult)) return null;
  const continued = won && state?.dailyResult === 'win' && state?.dailyKey === previousLocalDate(key);
  const streak = won ? (continued ? (state.dailyStreak || 0) + 1 : 1) : 0;
  return {
    dailyKey: key,
    dailyResult: won ? 'win' : 'loss',
    dailyStreak: streak,
    dailyBest: Math.max(state?.dailyBest || 0, streak),
  };
};
