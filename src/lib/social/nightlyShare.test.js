// The Nightly share: what may leave the game, and that it fits its slots.
// Every expectation is derived from the live tables (the streak table, the
// modifiers, the crews), so retuning the Nightly retunes these with it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CREWS, MODIFIERS, NIGHTLY_EVERY, NIGHTLY_MILESTONES, NIGHTLY_NEXT_MAX, NIGHTLY_PARAM, dailyFightFor,
  liveNightlyStreak, localDateKey, nextDailyRecord, nextNightlyMilestone, nightlyMilestone, nightlyNextLine,
  previousLocalDate, resolveCrew,
} from '../dailyFight.js';
import { arrivalFrom, shareLink } from '../arrival.js';
import { ALL_CARDS } from '@/stores/gameStore';
import { NAUGHTY_CREW } from '@/data/naughtyList';
import { TIER_ASIDES } from './ladder.js';
import { pullSpec } from './pullShare.js';
import {
  MONTHS, NIGHTLY_ARIA_MAX, NIGHTLY_CARD_LINE_MAX, NIGHTLY_H, NIGHTLY_SHARE, NIGHTLY_SHARE_TEXT_MAX,
  NIGHTLY_SMALL_LINE_MAX, NIGHTLY_TITLE_MAX, NIGHTLY_W, drawNightlyCard, nightLabel, nightlyPips, nightlySpecFor,
  nightlyWords, shareNightly,
} from './nightlyShare.js';

const EXPLICIT = /\b(fuck|shit|cock|dick|pussy|slut|whore|nude|naked|porn|nipple|orgasm|horny|sex)\b/i;
const NIGHT = '2026-12-08';
const BEFORE = previousLocalDate(NIGHT);

// Every record the Nightly can leave behind for tonight, across the streak
// table and past it, plus the extremes a hand-edited save could hold.
const STREAKS = [0, 1, 2, 3, 4, 6, 7, 8, 13, 14, 15, 99, 100, 999, 9999];
const records = () => {
  const out = [];
  for (const streak of STREAKS) {
    for (const best of [0, streak, streak + 1, 9999]) {
      out.push({ dailyKey: NIGHT, dailyResult: 'win', dailyStreak: Math.max(1, streak), dailyBest: best });
      out.push({ dailyKey: NIGHT, dailyResult: 'loss', dailyStreak: 0, dailyBest: best });
    }
  }
  return out;
};
const FIGHTS = [{}, { turn: 1, health: 30 }, { turn: 9, health: 1 }, { turn: 99, health: 30 }, { turn: 999, health: 999 }];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the night label', () => {
  it('names a local date key by day and month, and nothing else', () => {
    expect(nightLabel(NIGHT)).toBe('Nightly, 8 Dec');
    expect(nightLabel('2027-01-01')).toBe(`Nightly, 1 ${MONTHS[0]}`);
    for (let m = 0; m < 12; m += 1) expect(nightLabel(localDateKey(new Date(2026, m, 8)))).toBe(`Nightly, 8 ${MONTHS[m]}`);
    for (const bad of [undefined, null, '', '2026-13-01', '2026-00-10', '2026-12-32', '8 Dec', '2026-1-1', 20261208]) {
      expect(nightLabel(bad), String(bad)).toBeNull();
    }
  });
});

describe('the squares under the streak', () => {
  it('run from the last paying night to the next, as the streak table says', () => {
    for (let streak = 0; streak <= 60; streak += 1) {
      const { span, filled } = nightlyPips(streak);
      const { left } = nextNightlyMilestone(streak);
      expect(filled + left, `streak ${streak}`).toBe(span);
      expect(filled, `streak ${streak}`).toBeGreaterThanOrEqual(0);
      expect(filled, `streak ${streak}`).toBeLessThan(span);
      // A paying night starts the next run of squares empty.
      if (nightlyMilestone(streak)) expect(filled, `streak ${streak}`).toBe(0);
      expect(span, `streak ${streak}`).toBeLessThanOrEqual(Math.max(NIGHTLY_EVERY.every, NIGHTLY_MILESTONES.at(-1).night));
    }
    // One short of the first paying night: every square but one is won.
    const short = NIGHTLY_MILESTONES[0].night - 1;
    expect(nightlyPips(short)).toEqual({ span: NIGHTLY_MILESTONES[0].night, filled: short });
  });
});

describe('what a sat night shares', () => {
  it('is nothing for a night with no result booked, or a key that is not tonight', () => {
    const win = { dailyKey: NIGHT, dailyResult: 'win', dailyStreak: 2, dailyBest: 2 };
    expect(nightlySpecFor(win, NIGHT)).not.toBeNull();
    expect(nightlySpecFor(win, BEFORE)).toBeNull();
    expect(nightlySpecFor({ ...win, dailyResult: null }, NIGHT)).toBeNull();
    expect(nightlySpecFor({ ...win, dailyResult: 'draw' }, NIGHT)).toBeNull();
    expect(nightlySpecFor(win, 'tonight')).toBeNull();
    expect(nightlySpecFor(undefined, NIGHT)).toBeNull();
  });

  it('says a win in numbers: the turn, the health left, the live streak and a better best', () => {
    const record = { dailyKey: NIGHT, dailyResult: 'win', dailyStreak: 2, dailyBest: 5 };
    const spec = nightlySpecFor(record, NIGHT, { turn: 7, health: 12 });
    expect(spec.title).toBe(NIGHTLY_SHARE.title.win);
    expect(spec.line).toBe('Turn 7, 12 health left');
    // The same number the briefing's Streak cell shows.
    expect(spec.streak).toBe(String(liveNightlyStreak(record, NIGHT)));
    expect(spec.best).toBe('Best 5');
    expect(spec.next).toBe(nightlyNextLine(record, NIGHT));
    expect(spec.shareText).toContain('Nightly, 8 Dec.');
    expect(spec.shareText).toContain('Still standing on turn 7, 12 health left.');
    expect(spec.shareText).toContain('Streak 2. Best 5.');
    expect(spec.aria.startsWith(`${NIGHTLY_SHARE.button} this Nightly.`)).toBe(true);
    expect(spec.aria).toContain('18 plus');
  });

  it('says a loss without a streak it does not have, and leaves the best out when it is 0', () => {
    const spec = nightlySpecFor({ dailyKey: NIGHT, dailyResult: 'loss', dailyStreak: 0, dailyBest: 4 }, NIGHT, { turn: 9, health: 0 });
    expect(spec.title).toBe(NIGHTLY_SHARE.title.loss);
    expect(spec.line).toBe('On turn 9');
    expect(spec.streak).toBe('0');
    expect(spec.shareText).toContain('Tapped out on turn 9.');
    expect(spec.shareText).toContain('Best 4.');
    expect(spec.shareText).not.toContain('Streak');
    const fresh = nightlySpecFor({ dailyKey: NIGHT, dailyResult: 'loss', dailyStreak: 0, dailyBest: 0 }, NIGHT);
    expect(fresh.best).toBe('');
    expect(fresh.line).toBe('');
    expect(fresh.shareText).not.toMatch(/Best|Streak/);
  });

  it('links to the front door, tagged as a Nightly share, with the flag that opens the briefing', () => {
    const spec = nightlySpecFor({ dailyKey: NIGHT, dailyResult: 'win', dailyStreak: 1, dailyBest: 1 }, NIGHT);
    expect(spec.url).toBe(`${shareLink('nightly')}&${NIGHTLY_PARAM}`);
    const url = new URL(spec.url);
    expect(url.pathname).toBe('/');
    expect(url.searchParams.has(NIGHTLY_PARAM)).toBe(true);
    expect(arrivalFrom(url.search)).toBe('nightly');
  });

  it('never carries the night\'s rules, its name, a crew or any card, and stays safe for work', () => {
    const banned = new Set();
    const ban = (text) => { if (typeof text === 'string' && text.trim().length > 3) banned.add(text.trim().toLowerCase()); };
    for (const m of MODIFIERS) [m.name, m.flavour, m.rules].forEach(ban);
    for (const crew of [...CREWS, NAUGHTY_CREW]) {
      ban(crew.name);
      for (const card of resolveCrew(crew, ALL_CARDS)) [card.name, card.flavor, card.description].forEach(ban);
    }
    for (const card of ALL_CARDS) ban(card.name);
    Object.values(TIER_ASIDES).forEach(ban);
    // Two months of nights, so every modifier is met at least once.
    const seen = new Set();
    const words = [];
    for (let day = 0; day < 60; day += 1) {
      const key = localDateKey(new Date(2026, 10, 1 + day, 21, 0));
      seen.add(dailyFightFor(new Date(2026, 10, 1 + day, 21, 0)).modifier.id);
      for (const result of ['win', 'loss']) {
        const record = { dailyKey: key, dailyResult: result, dailyStreak: result === 'win' ? 4 : 0, dailyBest: 6 };
        for (const fight of FIGHTS) words.push(nightlyWords(nightlySpecFor(record, key, fight)));
      }
    }
    expect(seen.size).toBe(MODIFIERS.length);
    for (const record of records()) for (const fight of FIGHTS) words.push(nightlyWords(nightlySpecFor(record, NIGHT, fight)));
    expect(banned.size).toBeGreaterThan(ALL_CARDS.length / 2);
    for (const text of words) {
      expect(text).not.toMatch(EXPLICIT);
      expect(text).toContain('18+');
      const lower = text.toLowerCase();
      for (const phrase of banned) expect(lower.includes(phrase), `leaks "${phrase}"`).toBe(false);
    }
  });

  // "Same crew, same rules, for everyone that night": only the modifier and
  // the crew are keyed on the date, and they hold all night, with the season's
  // crew or without it. The player's deck is their own, shuffled at random.
  it('makes a true claim: one night is one crew and one set of rules, all night', () => {
    for (let day = 0; day < 30; day += 1) {
      for (const season of [null, NAUGHTY_CREW]) {
        const early = dailyFightFor(new Date(2026, 10, 1 + day, 0, 5), season);
        const late = dailyFightFor(new Date(2026, 10, 1 + day, 23, 55), season);
        expect(late.key).toBe(early.key);
        expect(late.modifier.id).toBe(early.modifier.id);
        expect(late.crew.id ?? late.crew.name).toBe(early.crew.id ?? early.crew.name);
      }
    }
  });

  it('agrees with the record the store books: the streak a win builds and the best a loss keeps', () => {
    const before = { dailyKey: BEFORE, dailyResult: 'win', dailyStreak: 2, dailyBest: 2 };
    const won = { ...before, ...nextDailyRecord(before, true, NIGHT) };
    const spec = nightlySpecFor(won, NIGHT, { turn: 7, health: 12 });
    expect(spec.streak).toBe(String(liveNightlyStreak(won, NIGHT)));
    expect(spec.shareText).toContain(`Streak ${won.dailyStreak}.`);
    expect(spec.shareText).toContain('Still standing on turn 7, 12 health left.');
    const lost = { ...before, ...nextDailyRecord(before, false, NIGHT) };
    const loss = nightlySpecFor(lost, NIGHT, { turn: 5 });
    expect(loss.shareText).toContain('Tapped out on turn 5.');
    expect(loss.shareText).toContain(`Best ${lost.dailyBest}.`);
    expect(loss.shareText).not.toContain('Streak');
    // A streak that died two nights ago is not tonight's to share.
    expect(nightlySpecFor({ ...before, dailyKey: previousLocalDate(BEFORE) }, NIGHT)).toBeNull();
  });

  it('reads health under 0 as 0, and leaves out a turn it was not given', () => {
    const record = { dailyKey: NIGHT, dailyResult: 'win', dailyStreak: 1, dailyBest: 1 };
    expect(nightlySpecFor(record, NIGHT, { turn: 4, health: -3 }).line).toBe('Turn 4, 0 health left');
    for (const turn of [0, Number.NaN, undefined, 'x']) {
      expect(nightlySpecFor(record, NIGHT, { turn, health: 9 }).line, String(turn)).toBe('');
    }
  });

  it('speaks in the House voice: no exclamation marks, and no shouting but the wordmark', () => {
    const copy = JSON.stringify(NIGHTLY_SHARE);
    expect(copy).not.toContain('!');
    expect(NIGHTLY_SHARE.kicker).toBe(pullSpec([]).kicker);
    for (const record of records()) {
      const spec = nightlySpecFor(record, NIGHT, FIGHTS[2]);
      const shouted = nightlyWords({ ...spec, kicker: '' }).match(/\b[A-Z]{2,}\b/g) || [];
      expect(shouted).toEqual([]);
    }
    for (const record of records()) expect(nightlyWords(nightlySpecFor(record, NIGHT, FIGHTS[2]))).not.toContain('!');
  });

  it('fits every slot, for every record and fight the table can produce', () => {
    for (const record of records()) {
      for (const fight of FIGHTS) {
        const spec = nightlySpecFor(record, NIGHT, fight);
        const where = `${record.dailyResult} ${record.dailyStreak}/${record.dailyBest} ${JSON.stringify(fight)}`;
        expect(spec.title.length, where).toBeLessThanOrEqual(NIGHTLY_TITLE_MAX);
        for (const line of [spec.label, spec.line, spec.best]) {
          expect(line.length, `${where}: ${line}`).toBeLessThanOrEqual(NIGHTLY_CARD_LINE_MAX);
        }
        expect(spec.next.length, where).toBeLessThanOrEqual(NIGHTLY_NEXT_MAX);
        for (const line of [spec.same, spec.footer]) expect(line.length).toBeLessThanOrEqual(NIGHTLY_SMALL_LINE_MAX);
        expect(spec.shareText.length, where).toBeLessThanOrEqual(NIGHTLY_SHARE_TEXT_MAX);
        expect(spec.aria.length, where).toBeLessThanOrEqual(NIGHTLY_ARIA_MAX);
        expect(spec.pips.span).toBeGreaterThan(0);
      }
    }
  });
});

describe('the card', () => {
  // A context whose text is measured at 0.6em a character, the way a wide
  // serif sets digits, so the shrink loop has something to do.
  const fakeContext = () => {
    const drawn = [];
    let size = 0;
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      textAlign: '',
      textBaseline: '',
      set font(value) { size = Number(/(\d+)px/.exec(value)[1]); },
      get font() { return `${size}px`; },
      measureText: (text) => ({ width: text.length * size * 0.6 }),
      fillRect: () => {},
      strokeRect: () => {},
      beginPath: () => {},
      rect: () => {},
      fill: () => {},
      fillText: (text, x, y) => drawn.push({ text, x, y, size, width: text.length * size * 0.6 }),
    };
    return { ctx, drawn };
  };

  it('draws every word the spec has, inside the frame, and nothing on a missing context', () => {
    const spec = nightlySpecFor({ dailyKey: NIGHT, dailyResult: 'win', dailyStreak: 9999, dailyBest: 9999 }, NIGHT, FIGHTS[4]);
    const { ctx, drawn } = fakeContext();
    expect(drawNightlyCard(ctx, spec)).toBe(true);
    const texts = drawn.map((d) => d.text);
    for (const word of [spec.kicker, spec.label, spec.title, spec.line, spec.streakLabel, spec.streak, spec.best, spec.next, spec.same, spec.mark, spec.footer]) {
      expect(texts).toContain(word);
    }
    for (const d of drawn) {
      expect(d.width, d.text).toBeLessThanOrEqual(NIGHTLY_W - 140);
      expect(d.y, d.text).toBeLessThan(NIGHTLY_H - 56);
    }
    expect(drawNightlyCard(null, spec)).toBe(false);
    expect(drawNightlyCard(ctx, null)).toBe(false);
  });
});

describe('sharing it', () => {
  const spec = nightlySpecFor({ dailyKey: NIGHT, dailyResult: 'win', dailyStreak: 3, dailyBest: 3 }, NIGHT, { turn: 6, health: 9 });

  it('hands the sheet the line, the title and the link', async () => {
    const share = vi.fn(() => Promise.resolve());
    expect(await shareNightly(spec, null, { share })).toBe('shared-text');
    expect(share).toHaveBeenCalledWith({ text: spec.shareText, title: spec.shareTitle, url: spec.url });
  });

  it('copies the line and the link where there is no sheet, and says when nothing went', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await shareNightly(spec, null, {})).toBe('copied');
    expect(writeText).toHaveBeenCalledWith(`${spec.shareText} ${spec.url}`);

    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('denied')) } });
    document.execCommand = vi.fn(() => false);
    expect(await shareNightly(spec, null, {})).toBe('download');
  });

  it('copies nothing when the player dismisses the sheet', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const share = vi.fn(() => Promise.reject(Object.assign(new Error('no'), { name: 'AbortError' })));
    expect(await shareNightly(spec, null, { share })).toBe('dismissed');
    expect(writeText).not.toHaveBeenCalled();
  });
});
