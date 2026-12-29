import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import loadConfig from 'tailwindcss/loadConfig';
import { describe, it, expect, afterEach } from 'vitest';
import {
  CREWS, MODIFIERS, NIGHTLY_EVERY, dailyFightFor, localDateKey, nextDailyRecord, nightlyMilestone, nightlyNextLine, resolveCrew,
} from './dailyFight';
import { PLAYER_MAX_HEALTH } from './effects';
import { fatigueForEmptyDraw } from './fatigue';
import { playerEnergyForTurn } from '@/components/GameBoard/turn';
import { NAUGHTY_CREW, NAUGHTY_LIST_SEASON } from '@/data/naughtyList';
import { PICTURES_OUT } from '@/data/picturesOut';
import { ALL_CARDS, FRESH_START } from '@/stores/gameStore';
import { applyHouseIntent, createHouseFight } from './houseBattle';
import {
  COMING_NIGHTS, HEADING_MAX, NIGHT_LOOKS, STAMP_MAX, TICK_FLOOR_MS, billing, billingLine, clockWords, comingNights,
  lookFor, nextTick, nightDay, ruleGlance, runRow, runWords, shiftKey, undercardLine, untilNextNight,
} from './nightlyPoster';

const colors = loadConfig(resolve(process.cwd(), 'tailwind.config.js')).theme.extend.colors;

// WCAG 2.x relative luminance and contrast.
const lin = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
};
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

const byId = (id) => MODIFIERS.find((m) => m.id === id);

describe('a look per night', () => {
  it('has one for every rule the calendar can deal, and none for a rule that is gone', () => {
    expect(Object.keys(NIGHT_LOOKS).sort()).toEqual(MODIFIERS.map((m) => m.id).sort());
    for (const modifier of MODIFIERS) expect(lookFor(modifier)).toBe(NIGHT_LOOKS[modifier.id]);
    expect(lookFor({ id: 'a-rule-with-no-poster' })).toBeTruthy();
  });

  it('makes no two nights alike', () => {
    for (const part of ['ink', 'ground', 'ray', 'icon', 'heading', 'stamp']) {
      const all = Object.values(NIGHT_LOOKS).map((look) => look[part]);
      expect(new Set(all).size, part).toBe(all.length);
    }
  });

  it.each(Object.entries(NIGHT_LOOKS))('%s fits its slots, in the House voice', (id, look) => {
    expect(look.heading.length).toBeLessThanOrEqual(HEADING_MAX);
    expect(look.stamp.length).toBeLessThanOrEqual(STAMP_MAX);
    for (const line of [look.heading, look.stamp]) {
      expect(line).toBe(line.trim());
      expect(line).not.toMatch(/!/);
      expect(line, 'CAPS are Chuck\'s').not.toMatch(/\b[A-Z]{2,}\b/);
      expect(line, 'a figure belongs under the rule').not.toMatch(/\d/);
    }
    // The poster's jokes stand beside the night's own line, so they do not repeat it.
    expect(byId(id).flavour.toLowerCase()).not.toContain(look.stamp.toLowerCase());
  });

  // axe cannot read a colour through the sunburst's gradient or the panel's,
  // so this is what holds the text on them.
  it.each(Object.entries(NIGHT_LOOKS))('%s is 4.5:1 or better wherever its text sits', (_id, { ink, ground, ray }) => {
    for (const under of [ground, ray, colors.night[950], colors.night[900], colors.night[700]]) {
      expect(ratio(ink, under), `ink ${ink} on ${under}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const text of ['#ffffff', colors.plush[100], colors.plush[200]]) {
      for (const under of [ground, ray]) expect(ratio(text, under), `${text} on ${under}`).toBeGreaterThanOrEqual(4.5);
    }
    // The tick on a night that is won.
    expect(ratio(colors.night[950], ink)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('tonight\'s rule at a glance', () => {
  const lead = { name: 'The Lead', attack: 7 };

  it.each(MODIFIERS.map((m) => [m.id, m]))('%s says a figure its own rule states', (_id, modifier) => {
    const glance = ruleGlance(modifier, lead);
    expect(glance.figure).not.toBe('');
    expect(glance.unit).not.toBe('');
    expect(glance.line).toMatch(/\.$/);
    expect(glance.meter).toBeTruthy();
    // "+1" is "1 extra" or "+1", "5" is "turn 5", "25" is "25 health".
    expect(modifier.rules).toMatch(new RegExp(`\\b${glance.figure.replace('+', '')}\\b`));
    expect(modifier.rules.toLowerCase()).toContain(glance.unit);
  });

  it('counts the energy the fight deals', () => {
    for (const modifier of MODIFIERS.filter((m) => m.extraEnergy)) {
      const { line, meter } = ruleGlance(modifier);
      expect(meter).toMatchObject({ usual: playerEnergyForTurn(1), tonight: playerEnergyForTurn(1, { modifier }) });
      expect(line).toBe(`You open with ${playerEnergyForTurn(1, { modifier })} energy to spend, not ${playerEnergyForTurn(1)}.`);
      expect(playerEnergyForTurn(2, { modifier }), 'the opening turn only, as the rule says').toBe(playerEnergyForTurn(2));
    }
  });

  it('counts the health, the fatigue and the attack from the tables the fight reads', () => {
    for (const modifier of MODIFIERS.filter((m) => m.startingHealth)) {
      expect(ruleGlance(modifier).line).toBe(
        `That is ${PLAYER_MAX_HEALTH - modifier.startingHealth} short of the usual ${PLAYER_MAX_HEALTH}.`,
      );
    }
    for (const modifier of MODIFIERS.filter((m) => m.fatigueFromTurn)) {
      const [first, second] = [fatigueForEmptyDraw(0), fatigueForEmptyDraw(1)];
      expect(ruleGlance(modifier).line).toBe(
        `The first fatigue of the fight costs ${first} health. Each one after costs ${second - first} more.`,
      );
    }
    for (const modifier of MODIFIERS.filter((m) => m.opponentAttack)) {
      expect(ruleGlance(modifier, lead).line).toBe(`The Lead sits down with ${7 + modifier.opponentAttack} attack, not 7.`);
      // With nobody on the poster there is still a true sentence.
      expect(ruleGlance(modifier, null)).toMatchObject({ meter: null, line: 'Yours keep the attack printed on them.' });
    }
  });
});

// The poster's figures against the table itself: a night dealt by the engine the
// server's fights are played and paid on, at every difficulty, since a night
// is the same night whichever the player has picked.
describe('what the poster says is what the fight deals', () => {
  const starter = ALL_CARDS.filter((card) => card.type === 'action').slice(0, 10);

  it.each(MODIFIERS.flatMap((m) => ['easy', 'normal', 'hard'].map((d) => [m.id, d])))('%s, %s', (id, difficulty) => {
    const nightly = byId(id);
    for (const crew of [...CREWS, NAUGHTY_CREW]) {
      const cards = resolveCrew(crew, ALL_CARDS);
      const { lead, under } = billing(cards);
      const { meter } = ruleGlance(nightly, lead);
      const fight = createHouseFight({ seed: 7, playerCards: starter, opponentCards: cards, difficulty, nightly });
      const table = [...fight.opponent.field, ...fight.opponent.deck];
      const dealt = table.find((card) => String(card.id) === String(lead.id));
      for (const card of under) expect(table.map((c) => String(c.id))).toContain(String(card.id));
      expect(dealt.attack).toBe(nightly.opponentAttack ? meter.tonight : lead.attack);
      expect(fight.player.energy).toBe(nightly.extraEnergy ? meter.tonight : playerEnergyForTurn(1));
      const health = nightly.startingHealth ? meter.tonight : PLAYER_MAX_HEALTH;
      expect([fight.player.hp, fight.opponent.hp]).toEqual([health, health]);
    }
  });
});

// A ten card deck is dry by turn 6, and at two of the three difficulties an
// empty deck costs fatigue from there, so a night set later than that is not
// where the count starts: the sentence is about the fight and not about that turn.
describe('the fatigue line', () => {
  const deck = FRESH_START.cardIds.slice(0, 10).map((id) => ALL_CARDS.find((card) => card.id === id));
  const ticks = (nightly, difficulty) => {
    let state = createHouseFight({ seed: 5, playerCards: deck, opponentCards: resolveCrew(CREWS[0], ALL_CARDS), difficulty, nightly });
    state = applyHouseIntent({ ...state, player: { ...state.player, hp: 500, maxHp: 500 } }, { t: 'mulligan', toss: [] }).state;
    const taken = [];
    while (state.turn < nightly.fatigueFromTurn + 2) {
      const before = state.stats.fatigueTaken;
      state = applyHouseIntent(state, { t: 'end' }).state;
      const cost = state.stats.fatigueTaken - before;
      if (cost) taken.push({ turn: state.turn, cost });
    }
    return taken;
  };

  it.each(MODIFIERS.filter((m) => m.fatigueFromTurn).map((m) => [m.id, m]))('%s is true at every difficulty', (_id, nightly) => {
    const nights = ['easy', 'normal', 'hard'].map((difficulty) => ticks(nightly, difficulty));
    for (const taken of nights) {
      expect(taken.some(({ turn }) => turn === nightly.fatigueFromTurn), 'the rule itself').toBe(true);
      expect(taken.map(({ cost }) => cost)).toEqual(taken.map((_, i) => fatigueForEmptyDraw(i)));
    }
    const onTheNight = nights.map((taken) => taken.find(({ turn }) => turn === nightly.fatigueFromTurn).cost);
    if (new Set(onTheNight).size > 1 || onTheNight[0] !== fatigueForEmptyDraw(0)) {
      expect(ruleGlance(nightly).line).toContain('The first fatigue of the fight');
    }
  });
});

describe('who is on the poster', () => {
  const crews = [...CREWS, NAUGHTY_CREW];

  it.each(crews.map((c) => [c.name, c]))('%s: three of the crew, each with a picture on disk', (_name, crew) => {
    const deck = resolveCrew(crew, ALL_CARDS);
    const bill = billing(deck);
    const drawn = [bill.lead, ...bill.under];
    expect(drawn).toHaveLength(3);
    for (const card of drawn) {
      expect(crew.cards.map(String)).toContain(String(card.id));
      expect(card.type, card.name).toBe('action');
      expect(PICTURES_OUT.map(String)).not.toContain(String(card.id));
      expect(existsSync(resolve(process.cwd(), `public/cards/${card.id}.webp`)), `${card.name}'s art`).toBe(true);
    }
    // Every creature in the deck is billed once, drawn or named.
    const billed = [...drawn, ...bill.rest].map((c) => c.id).sort();
    expect(billed).toEqual(deck.filter((c) => c.type === 'action').map((c) => c.id).sort());
    for (const card of drawn) expect(billingLine(bill)).toContain(card.name);
    for (const card of bill.rest) expect(undercardLine(bill)).toContain(card.name);
  });

  const card = (id, rarity, type = 'action') => ({ id, name: id, rarity, type });

  it('puts the rarest on top, and never gives away a trap', () => {
    const bill = billing([card('a', 'common'), card('trap', 'legendary', 'trap'), card('b', 'rare'), card('c', 'epic'), card('d', 'rare')]);
    expect([bill.lead.id, ...bill.under.map((c) => c.id)]).toEqual(['c', 'b', 'd']);
    expect(billingLine(bill)).toBe('c on top. b and d underneath.');
    expect(undercardLine(bill)).toBe('Also turning up: a.');
    expect(JSON.stringify(bill)).not.toContain('trap');
  });

  it('names a bear whose picture is away without drawing it', () => {
    const [away] = PICTURES_OUT;
    if (away === undefined) return;
    const bill = billing([card(away, 'legendary'), card('b', 'common')]);
    expect(bill.lead.id).toBe('b');
    expect(bill.rest.map((c) => c.id)).toEqual([away]);
  });

  it('copes with nobody', () => {
    expect(billing([])).toEqual({ lead: null, under: [], rest: [] });
    expect(billingLine(billing([]))).toBe('');
    expect(undercardLine(billing([]))).toBe('');
  });
});

describe('the run as a row of nights', () => {
  const KEY = '2026-12-23';
  const states = (row) => row.map((n) => n.state).join(' ');
  const last = shiftKey(KEY, -1);

  it('is a week that ends on a paying night, whatever the streak', () => {
    for (const streak of [0, 1, 2, 3, 6, 7, 8, 13, 14, 20, 21, 99999]) {
      const row = runRow({ dailyKey: last, dailyResult: 'win', dailyStreak: streak }, KEY);
      expect(row).toHaveLength(NIGHTLY_EVERY.every);
      expect(row.at(-1).packs, `after ${streak}`).toBeGreaterThan(0);
      for (const night of row) expect(night.packs).toBe(nightlyMilestone(night.night)?.packs || 0);
      const next = row.find((n) => n.state === 'next');
      expect(next).toMatchObject({ night: streak + 1, key: KEY, tonight: true });
    }
  });

  it('points at the night the line beside it names, unless that is past the row', () => {
    for (let streak = 0; streak < 30; streak += 1) {
      const record = { dailyKey: last, dailyResult: 'win', dailyStreak: streak };
      const paying = runRow(record, KEY).find((n) => n.packs && n.state !== 'won');
      expect(nightlyNextLine(record, KEY)).toContain(`Win ${paying.night} nights running`);
    }
  });

  it('counts a live run back over the nights it was won on', () => {
    const row = runRow({ dailyKey: last, dailyResult: 'win', dailyStreak: 2 }, KEY);
    expect(states(row)).toBe('won won next ahead ahead ahead ahead');
    expect(row.map((n) => n.key)).toEqual(['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
    expect(row.map((n) => n.short)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  });

  it('follows what the store writes: a win fills tonight, a loss starts tomorrow', () => {
    const before = { dailyKey: last, dailyResult: 'win', dailyStreak: 2, dailyBest: 2 };
    const won = runRow(nextDailyRecord(before, true, KEY), KEY);
    expect(states(won)).toBe('won won won ahead ahead ahead ahead');
    expect(won[2]).toMatchObject({ tonight: true, key: KEY, packs: nightlyMilestone(3).packs });
    const lost = runRow(nextDailyRecord(before, false, KEY), KEY);
    expect(states(lost)).toBe('next ahead ahead ahead ahead ahead ahead');
    expect(lost[0]).toMatchObject({ night: 1, tonight: false, key: shiftKey(KEY, 1) });
  });

  it('shows a week just finished whole, and turns over the next night', () => {
    const record = nextDailyRecord({ dailyKey: last, dailyResult: 'win', dailyStreak: 6 }, true, KEY);
    expect(states(runRow(record, KEY))).toBe('won won won won won won won');
    const after = runRow(record, shiftKey(KEY, 1));
    expect(after[0]).toMatchObject({ night: 8, state: 'next' });
  });

  it('starts over after a missed night, and for a save with nothing in it', () => {
    const missed = { dailyKey: shiftKey(KEY, -2), dailyResult: 'win', dailyStreak: 5, dailyBest: 5 };
    for (const record of [missed, {}, undefined, null]) {
      expect(runRow(record, KEY)[0]).toMatchObject({ night: 1, state: 'next', tonight: true });
    }
  });

  it('says each night in words', () => {
    const row = runRow({ dailyKey: last, dailyResult: 'win', dailyStreak: 2 }, KEY);
    expect(runWords(row[0])).toBe('Night 1, Monday: won.');
    expect(runWords(row[2])).toBe('Night 3, tonight: not played yet. Pays a card pack.');
    expect(runWords(row[6])).toBe('Night 7, Sunday: not played yet. Pays 2 card packs.');
    const lost = runRow({ dailyKey: KEY, dailyResult: 'loss', dailyStreak: 0 }, KEY);
    expect(runWords(lost[0])).toBe('Night 1, tomorrow: not played yet.');
    expect(runWords(runRow({ dailyKey: KEY, dailyResult: 'win', dailyStreak: 1 }, KEY)[0])).toBe('Night 1, tonight: won.');
  });

  it('reads a key as a date in any month', () => {
    expect(nightDay('2027-01-01')).toEqual({ weekday: 'Friday', short: 'Fri', date: '1 Jan' });
    expect(shiftKey('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftKey('2028-03-01', -1)).toBe('2028-02-29');
  });
});

describe('the next few nights', () => {
  const KEY = '2026-12-23';
  const dates = [1, 2, 3].map((d) => new Date(2026, 11, 23 + d, 21));
  const answer = (seasons, more = {}) => ({ loaded: true, serverNow: '2026-12-23T10:00:00.000Z', seasons, previewId: null, ...more });
  // A window on the player's own calendar, so the test reads the same anywhere.
  const season = (from, to, status = 'active') => ({
    ...NAUGHTY_LIST_SEASON, status, starts_at: from.toISOString(), ends_at: to.toISOString(),
  });
  const crews = (snapshot) => comingNights(KEY, snapshot).map((n) => n.crew);

  it('are the fights those dates will deal', () => {
    const nights = comingNights(KEY, answer([]));
    expect(nights).toHaveLength(COMING_NIGHTS);
    dates.forEach((date, i) => {
      const fight = dailyFightFor(date);
      expect(nights[i]).toMatchObject({ key: fight.key, modifier: fight.modifier, crew: fight.crew.name, tomorrow: i === 0 });
    });
  });

  it('are the seasonal crew\'s while the season has the whole night', () => {
    expect(crews(answer([season(new Date(2026, 11, 1), new Date(2027, 0, 7))]))).toEqual(Array(3).fill(NAUGHTY_CREW.name));
    // The rule is the date's either way.
    expect(comingNights(KEY, answer([season(new Date(2026, 11, 1), new Date(2027, 0, 7))])).map((n) => n.modifier.id))
      .toEqual(dates.map((d) => dailyFightFor(d).modifier.id));
  });

  it('leave the crew out of a night the season opens or shuts on', () => {
    const plain = dates.map((d) => dailyFightFor(d).crew.name);
    expect(crews(answer([season(new Date(2026, 11, 1), new Date(2026, 11, 25, 10))]))).toEqual([NAUGHTY_CREW.name, null, plain[2]]);
    expect(crews(answer([season(new Date(2026, 11, 25, 10), new Date(2027, 0, 7), 'upcoming')]))).toEqual([plain[0], null, NAUGHTY_CREW.name]);
    // Shut on the stroke of midnight, the night after belongs to the regulars.
    expect(crews(answer([season(new Date(2026, 11, 1), new Date(2026, 11, 25))]))).toEqual([NAUGHTY_CREW.name, plain[1], plain[2]]);
  });

  it('leave the crew out when this device cannot know', () => {
    const open = [season(new Date(2026, 11, 1), new Date(2027, 0, 7))];
    for (const snapshot of [
      undefined, null, { loaded: false, seasons: [] },
      answer(open, { serverNow: null }), answer(open, { previewId: 'naughty-list' }),
      answer([{ ...open[0], ends_at: 'whenever' }]),
    ]) expect(crews(snapshot)).toEqual([null, null, null]);
    // Still a true look at the rules.
    expect(comingNights(KEY, null).map((n) => n.modifier.id)).toEqual(dates.map((d) => dailyFightFor(d).modifier.id));
  });

  it('ignore a season that is over', () => {
    expect(crews(answer([season(new Date(2025, 11, 1), new Date(2027, 0, 7), 'ended')]))).toEqual(dates.map((d) => dailyFightFor(d).crew.name));
  });
});

describe('the countdown', () => {
  const realZone = process.env.TZ;
  afterEach(() => {
    if (realZone === undefined) delete process.env.TZ;
    else process.env.TZ = realZone;
  });

  // The night is over when the key changes and not a millisecond either side,
  // so the clock is held to the key and not to a figure. The dates cover the
  // two clock changes of each zone that has them, and zones whose midnight is
  // a half hour or a day away from UTC's.
  it.each([
    ['UTC', ['2026-12-23T21:13:07Z']],
    ['Australia/Brisbane', ['2026-12-23T11:13:07Z', '2026-12-23T14:00:00Z']],
    ['Asia/Kolkata', ['2026-12-23T18:29:59.999Z', '2026-12-23T18:30:00Z']],
    ['America/New_York', ['2026-03-08T05:30:00Z', '2026-11-01T04:30:00Z', '2026-11-02T04:59:59Z']],
    ['Europe/London', ['2026-03-29T00:30:00Z', '2026-10-25T00:30:00Z']],
    ['Pacific/Kiritimati', ['2026-12-23T09:59:59Z']],
    ['Pacific/Pago_Pago', ['2026-12-23T11:00:00Z']],
    // Its spring change skips midnight itself: the day starts at one.
    ['America/Santiago', ['2026-09-06T02:00:00Z']],
  ])('runs out as the key rolls over in %s', (zone, moments) => {
    process.env.TZ = zone;
    for (const moment of moments) {
      const now = new Date(moment);
      const left = untilNextNight(now);
      expect(left, moment).toBeGreaterThan(0);
      expect(left, moment).toBeLessThanOrEqual(25 * 60 * 60 * 1000);
      const key = localDateKey(now);
      expect(localDateKey(new Date(now.getTime() + left)), moment).toBe(shiftKey(key, 1));
      expect(localDateKey(new Date(now.getTime() + left - 1)), moment).toBe(key);
    }
  });

  it('is an hour short in spring and an hour long in autumn', () => {
    process.env.TZ = 'America/New_York';
    const hours = (moment) => untilNextNight(new Date(moment)) / 3_600_000;
    expect(hours('2026-03-08T05:00:00Z')).toBe(23);
    expect(hours('2026-11-01T04:00:00Z')).toBe(25);
  });

  it('reads in hours, then in minutes and seconds', () => {
    const s = 1000; const m = 60 * s; const h = 60 * m;
    expect(clockWords(5 * h + 12 * m + 59 * s)).toBe('5h 12m');
    expect(clockWords(h)).toBe('1h 0m');
    expect(clockWords(h - 1)).toBe('59m 59s');
    expect(clockWords(12 * m + 5 * s)).toBe('12m 05s');
    expect(clockWords(9 * s + 999)).toBe('9s');
    expect(clockWords(0)).toBe('0s');
    expect(clockWords(-5)).toBe('0s');
  });

  it('is read again just as its words change, and never past midnight', () => {
    for (const left of [7_432_100, 3_600_001, 3_599_999, 61_500, 2_750, 900]) {
      const wait = nextTick(left);
      expect(wait).toBeGreaterThanOrEqual(TICK_FLOOR_MS);
      expect(wait, `${left} left`).toBeLessThanOrEqual(left);
      if (wait > TICK_FLOOR_MS && wait < left) {
        expect(clockWords(left - wait), `${left} left`).not.toBe(clockWords(left));
        expect(clockWords(left - wait + 2), `${left} left`).toBe(clockWords(left));
      }
    }
    expect(nextTick(0)).toBe(TICK_FLOOR_MS);
  });
});
