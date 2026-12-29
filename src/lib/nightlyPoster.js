// The Nightly's poster: everything the briefing draws that is not the fight
// itself. Pure, and built from the modules the fight is dealt from
// (dailyFight.js, GameBoard/turn.js, fatigue.js, effects.js), so a retuned
// night retunes its own poster. dailyFight.js is bundled into an edge function
// and stays as it is: how a night looks on a wall is nobody's business but
// this file's.
//
// Relative imports only: e2e imports this module under node.

import {
  dailyFightFor, liveNightlyStreak, localDateKey, nightlyMilestone, packWords, NIGHTLY_EVERY,
} from './dailyFight.js';
import { fatigueForEmptyDraw } from './fatigue.js';
import { PLAYER_MAX_HEALTH } from './effects.js';
import { RARITY_ORDER } from './rarity.js';
import { nextReset } from './resetTimer.js';
import { playerEnergyForTurn } from '../components/GameBoard/turn.js';
import { NAUGHTY_CREW } from '../data/naughtyList.js';
import { pictureIsOut } from '../data/picturesOut.js';

// Budgets in characters, each measured against its slot at 320px.
export const HEADING_MAX = 26; // the small-caps line over the night's name, on one line
export const STAMP_MAX = 14; // the rubber stamp across the art

/**
 * One look per rule, so a regular can tell the night from across the room.
 * House voice in `heading` and `stamp`: no exclamation marks, and never a
 * claim about the rules, which are printed in plain words under the figure.
 * `ink` is the spot colour (it carries text, on the ground, the ray and the
 * dialog's own panel), `ground` the sheet it is printed on and `ray` the
 * sunburst's lighter stripe. nightlyPoster.test.js measures all of them.
 */
export const NIGHT_LOOKS = Object.freeze({
  'open-bar': {
    ink: '#FFC46B', ground: '#43210A', ray: '#573011', icon: 'beer',
    heading: 'Everybody gets a wet one', stamp: 'Bottoms up',
  },
  'last-call': {
    ink: '#FF9E94', ground: '#430F14', ray: '#59191E', icon: 'light',
    heading: 'Some of us finish early', stamp: 'Hands in sight',
  },
  'short-pour': {
    ink: '#7FE3E6', ground: '#0A2F38', ray: '#12414C', icon: 'glass',
    heading: 'It is how he holds it', stamp: 'Size noted',
  },
  'shaved-dice': {
    ink: '#D9BCFF', ground: '#2B1846', ray: '#3B2559', icon: 'dice',
    heading: 'Smooth where it counts', stamp: 'Hairless',
  },
  'happy-ending': {
    ink: '#FFA6CE', ground: '#450E2C', ray: '#5A193D', icon: 'bath',
    heading: 'Everyone leaves relaxed', stamp: 'Towels extra',
  },
  'two-for-one': {
    ink: '#A5E6A0', ground: '#10301C', ray: '#1A432A', icon: 'bed',
    heading: 'Room for one in the middle', stamp: 'Bring a friend',
  },
  'one-last-round': {
    ink: '#AECBFF', ground: '#132446', ray: '#1E335B', icon: 'pill',
    heading: 'The pill has kicked in', stamp: 'Up all night',
  },
});

// A rule nobody has drawn a poster for yet still gets one.
const PLAIN_LOOK = NIGHT_LOOKS['open-bar'];

export const lookFor = (modifier) => NIGHT_LOOKS[modifier?.id] || PLAIN_LOOK;

/**
 * Tonight's rule at a glance: one figure, its unit, what it does to the
 * player's turn in one plain sentence, and a small meter of the same thing.
 * Every number is worked out from what the fight is dealt with. `lead` is the
 * bear on the poster, for the night that changes what it hits for.
 */
export const ruleGlance = (modifier = {}, lead = null) => {
  if (modifier.extraEnergy) {
    const usual = playerEnergyForTurn(1);
    const tonight = playerEnergyForTurn(1, { modifier });
    return {
      figure: `+${tonight - usual}`,
      unit: 'energy',
      line: `You open with ${tonight} energy to spend, not ${usual}.`,
      meter: { kind: 'pips', usual, tonight },
    };
  }
  if (modifier.fatigueFromTurn) {
    const first = fatigueForEmptyDraw(0);
    const step = fatigueForEmptyDraw(first) - first;
    return {
      figure: String(modifier.fatigueFromTurn),
      unit: 'turn',
      unitFirst: true,
      // Of the fight, not of the night: an empty deck starts the same count, and
      // on Normal and Hard that is turn 6, whatever the night's own clock says.
      line: `The first fatigue of the fight costs ${first} health. Each one after costs ${step} more.`,
      meter: { kind: 'turns', from: modifier.fatigueFromTurn, count: modifier.fatigueFromTurn + 4 },
    };
  }
  if (modifier.startingHealth) {
    return {
      figure: String(modifier.startingHealth),
      unit: 'health',
      line: `That is ${PLAYER_MAX_HEALTH - modifier.startingHealth} short of the usual ${PLAYER_MAX_HEALTH}.`,
      meter: { kind: 'health', usual: PLAYER_MAX_HEALTH, tonight: modifier.startingHealth },
    };
  }
  if (modifier.opponentAttack) {
    const usual = Number(lead?.attack);
    const tonight = usual + modifier.opponentAttack;
    return {
      figure: `+${modifier.opponentAttack}`,
      unit: 'attack',
      line: lead?.name && Number.isFinite(usual)
        ? `${lead.name} sits down with ${tonight} attack, not ${usual}.`
        : 'Yours keep the attack printed on them.',
      meter: Number.isFinite(usual) ? { kind: 'pips', usual, tonight } : null,
    };
  }
  return { figure: '', unit: '', line: '', meter: null };
};

const rank = (card) => RARITY_ORDER.indexOf(card.rarity);

/**
 * Who is on the poster: the lead and two of the crew, from the deck the fight
 * is dealt from (resolveCrew). Creatures only, since a trap is face down until
 * it goes off, and never a bear whose picture is away. The rarest leads; at
 * the same rarity the roster's own order stands. `rest` is every other
 * creature in the deck, a picture or not: they are turning up all the same.
 */
export const billing = (cards = []) => {
  const bears = cards.filter((card) => card?.type === 'action');
  const drawn = bears
    .filter((card) => !pictureIsOut(card.id))
    .map((card, i) => ({ card, i }))
    .sort((a, b) => rank(b.card) - rank(a.card) || a.i - b.i)
    .map(({ card }) => card);
  const [lead = null, ...others] = drawn;
  const under = others.slice(0, 2);
  const rest = bears.filter((card) => card !== lead && !under.includes(card));
  return { lead, under, rest };
};

const listed = (names) => (
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
);

/** "The Godfluffer on top. Bail-Money Bonnie and Bouncer Bruno underneath." */
export const billingLine = ({ lead, under = [] } = {}) => {
  if (!lead) return '';
  const below = listed(under.map((card) => card.name));
  return `${lead.name} on top.${below ? ` ${below} underneath.` : ''}`;
};

/** "Also turning up: Shit-Talk Sally and Sticky Mickey." or '' when the poster has them all. */
export const undercardLine = ({ rest = [] } = {}) => (
  rest.length ? `Also turning up: ${listed(rest.map((card) => card.name))}.` : ''
);

const WEEKDAYS = Object.freeze(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
const MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);

// A night's key is a calendar date. Read at noon, so no clock change moves it.
const noonOf = (key, days = 0) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d + days, 12);
};

export const shiftKey = (key, days) => localDateKey(noonOf(key, days));

/** A key as the poster prints it: { weekday: 'Wednesday', short: 'Wed', date: '23 Dec' }. */
export const nightDay = (key) => {
  const date = noonOf(key);
  const weekday = WEEKDAYS[date.getDay()];
  return { weekday, short: weekday.slice(0, 3), date: `${date.getDate()} ${MONTHS[date.getMonth()]}` };
};

/**
 * The run as a row of nights, ending on a paying one. `next` is the night the
 * next win makes: tonight while the seat is open, tomorrow once tonight is
 * lost (a loss starts the run over). A night won tonight is `won` and still
 * `tonight`. The row turns over when the next win would be past its end, so a
 * week just finished is shown whole for the rest of that night.
 */
export const runRow = (record, key) => {
  const booked = record?.dailyKey === key ? record?.dailyResult : null;
  const live = liveNightlyStreak(record, key);
  const won = booked === 'win';
  const focus = won ? live : live + 1;
  const focusKey = booked && !won ? shiftKey(key, 1) : key;
  const { every } = NIGHTLY_EVERY;
  const first = Math.floor((Math.max(1, focus) - 1) / every) * every + 1;
  return Array.from({ length: every }, (_, i) => {
    const night = first + i;
    const nightKey = shiftKey(focusKey, night - focus);
    const state = night < focus || (won && night === focus) ? 'won' : night === focus ? 'next' : 'ahead';
    return {
      night, key: nightKey, state, tonight: nightKey === key, packs: nightlyMilestone(night)?.packs || 0, ...nightDay(nightKey),
    };
  });
};

/** One square of the row in words, for a player who cannot see it. */
export const runWords = ({ night, weekday, state, tonight, packs }) => {
  const when = tonight ? 'tonight' : state === 'next' ? 'tomorrow' : weekday;
  const how = state === 'won' ? 'won' : 'not played yet';
  return `Night ${night}, ${when}: ${how}.${packs ? ` Pays ${packWords(packs)}.` : ''}`;
};

/** Said beside the row, plain: what nextDailyRecord does to a run. */
export const RUN_RULE = 'One sitting a night. Lose it or miss it and the run starts over.';

// Whether the seasonal crew has the table for the whole of a night. true,
// false, or null when this device cannot say: no word from the server yet, a
// staff preview, a date it cannot read, or a season that opens or shuts part
// way through. The server deals whoever is on the floor at the moment the
// player sits down (houseDeal.js), so half a night is not an answer.
const seasonHasNight = (key, snapshot) => {
  if (!snapshot?.loaded || !snapshot.serverNow || snapshot.previewId) return null;
  const from = noonOf(key).setHours(0, 0, 0, 0);
  const to = nextReset(false, noonOf(key)).getTime();
  let answer = false;
  for (const season of snapshot.seasons || []) {
    if (season.status !== 'active' && season.status !== 'upcoming') continue;
    const starts = season.status === 'active' ? -Infinity : Date.parse(season.starts_at);
    const ends = Date.parse(season.ends_at);
    if (Number.isNaN(starts) || Number.isNaN(ends)) return null;
    if (starts <= from && ends >= to) return true;
    if (starts < to && ends > from) answer = null;
  }
  return answer;
};

export const COMING_NIGHTS = 3;

/**
 * The nights after `key`. The rule is worked out from the date and nothing
 * else, so it is certain. The crew is too, unless a season is about: then it
 * is named only when the season covers the whole night or none of it, and is
 * null otherwise. A guess is not printed.
 */
export const comingNights = (key, snapshot, count = COMING_NIGHTS) => Array.from({ length: count }, (_, i) => {
  const night = shiftKey(key, i + 1);
  const seasonal = seasonHasNight(night, snapshot);
  const { modifier, crew } = dailyFightFor(noonOf(night), seasonal ? NAUGHTY_CREW : null);
  return { key: night, modifier, crew: seasonal === null ? null : crew.name, tomorrow: i === 0, ...nightDay(night) };
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** Until the night turns over: the player's own midnight, where the key changes. */
export const untilNextNight = (now = new Date()) => Math.max(0, nextReset(false, now) - now);

/** "5h 12m", then "12m 05s" in the last hour, then "9s". */
export const clockWords = (ms) => {
  const left = Math.max(0, ms);
  if (left >= HOUR) return `${Math.floor(left / HOUR)}h ${Math.floor((left % HOUR) / MINUTE)}m`;
  const seconds = Math.floor((left % MINUTE) / SECOND);
  if (left >= MINUTE) return `${Math.floor(left / MINUTE)}m ${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
};

/**
 * How long until clockWords says something else, and never past the turn of
 * the night. The floor keeps a clock that does not move (a test's, a sleeping
 * laptop's) from being asked in a tight loop.
 */
export const TICK_FLOOR_MS = 250;
export const nextTick = (ms) => {
  const step = ms >= HOUR ? MINUTE : SECOND;
  return Math.max(TICK_FLOOR_MS, Math.min((ms % step) + 1, ms));
};
