import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import DailyFight from './DailyFight';
import {
  dailyFightFor, localDateKey, nightlyNextLine, previousLocalDate, resolveCrew, NIGHTLY_MILESTONES, packWords,
} from '@/lib/dailyFight';
import { DOUBLE_PRESS_MS } from '@/lib/keyRepeat';
import { billing, comingNights, lookFor, ruleGlance, runRow } from '@/lib/nightlyPoster';
import { applySeasonSnapshot, resetSeasonSnapshot } from '@/lib/seasons';
import { NIGHTLY_SHARE } from '@/lib/social/nightlyShare';
import { NAUGHTY_CREW, NAUGHTY_LIST_SEASON } from '@/data/naughtyList';
import { ALL_CARDS } from '@/stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
const TONIGHT = new Date(2026, 10, 6, 21);
const fight = dailyFightFor(TONIGHT);

beforeEach(() => {
  // The poster shows the night it is on the player's own clock, so the clock
  // is on the fight's night (the date only: timers stay real).
  vi.setSystemTime(TONIGHT);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  vi.useRealTimers();
  resetSeasonSnapshot();
});

// The seat is dead for a double tap's length after the poster opens.
const settle = () => act(async () => { await new Promise((r) => { setTimeout(r, DOUBLE_PRESS_MS + 50); }); });

const button = (name) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const cell = (term) => [...container.querySelectorAll('dt')].find((dt) => dt.textContent === term)?.nextElementSibling?.textContent;
const nextLine = () => container.querySelector('[data-nightly-next]')?.textContent;

describe('Nightly', () => {
  it('states the rules in plain words and starts the fight', async () => {
    const onStart = vi.fn();
    await act(async () => {
      root.render(<DailyFight fight={fight} record={{}} onClose={() => {}} onStart={onStart} />);
    });
    expect(container.querySelector('[data-daily-rules]').textContent).toBe(fight.modifier.rules);
    expect(container.textContent).toContain(fight.crew.name);
    // The second tap of the double tap that opened the poster lands where the
    // seat now is, and there is only one sitting a night.
    await act(async () => { button('Take the seat').click(); });
    expect(onStart).not.toHaveBeenCalled();
    await settle();
    await act(async () => { button('Take the seat').click(); });
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('does not take the seat again for a key held down', async () => {
    await act(async () => {
      root.render(<DailyFight fight={fight} record={{}} onClose={() => {}} onStart={() => {}} />);
    });
    await settle();
    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    await act(async () => { button('Take the seat').dispatchEvent(held); });
    expect(held.defaultPrevented).toBe(true);
  });

  // A sat night can be shown off from the briefing too: the result and the
  // streak, never the rules or the crew printed above the button.
  it('offers a sat night to share, and an open one nothing', async () => {
    await act(async () => {
      root.render(<DailyFight fight={fight} record={{}} onClose={() => {}} onStart={() => {}} />);
    });
    expect(container.querySelector('[data-share-nightly]')).toBeNull();
    await act(async () => {
      root.render(
        <DailyFight
          fight={fight}
          record={{ dailyKey: fight.key, dailyResult: 'win', dailyStreak: 2, dailyBest: 4 }}
          onClose={() => {}}
          onStart={() => {}}
        />,
      );
    });
    const share = container.querySelector('[data-share-nightly]');
    expect(share?.textContent.trim()).toBe('Share');
    const said = share.getAttribute('aria-label');
    expect(said).toBe('Share this Nightly. Still standing. Streak 2. Best 4. 18 plus.');
    for (const secret of [fight.modifier.name, fight.modifier.rules, fight.crew.name]) expect(said).not.toContain(secret);
    // Last night's result is not tonight's to share.
    await act(async () => {
      root.render(
        <DailyFight
          fight={fight}
          record={{ dailyKey: previousLocalDate(fight.key), dailyResult: 'win', dailyStreak: 2, dailyBest: 4 }}
          onClose={() => {}}
          onStart={() => {}}
        />,
      );
    });
    expect(container.querySelector('[data-share-nightly]')).toBeNull();
  });

  it('will not offer a second sitting once tonight is booked', async () => {
    const onStart = vi.fn();
    await act(async () => {
      root.render(
        <DailyFight
          fight={fight}
          record={{ dailyKey: fight.key, dailyResult: 'win', dailyStreak: 2, dailyBest: 4 }}
          onClose={() => {}}
          onStart={onStart}
        />,
      );
    });
    expect(button('Take the seat')).toBeFalsy();
    expect(container.textContent).toContain('You already won tonight');
    expect(container.textContent).toContain('2');
  });

  // The Streak is the one a win tonight carries on, and the line under it
  // names the next paying night and the wins left to it. Seeded one win short
  // of the first paying night, read from the table rather than restated.
  const first = NIGHTLY_MILESTONES[0];

  it('shows a live streak and the wins left to the next payout', async () => {
    const streak = first.night - 1;
    const record = { dailyKey: previousLocalDate(fight.key), dailyResult: 'win', dailyStreak: streak, dailyBest: streak };
    await act(async () => {
      root.render(<DailyFight fight={fight} record={record} onClose={() => {}} onStart={() => {}} />);
    });
    expect(cell('Streak')).toBe(String(streak));
    expect(nextLine()).toBe(nightlyNextLine(record, fight.key));
    expect(nextLine()).toContain('1 to go');
    expect(button('Take the seat')).toBeTruthy();
  });

  it('reads a dead streak as 0, with its best kept, and names the first payout', async () => {
    const record = {
      dailyKey: previousLocalDate(previousLocalDate(fight.key)), dailyResult: 'win', dailyStreak: 5, dailyBest: 5,
    };
    await act(async () => {
      root.render(<DailyFight fight={fight} record={record} onClose={() => {}} onStart={() => {}} />);
    });
    expect(cell('Streak')).toBe('0');
    expect(cell('Best')).toBe('5');
    expect(nextLine()).toBe(nightlyNextLine({}, fight.key));
    expect(nextLine()).toContain(`Win ${first.night} nights running: ${packWords(first.packs)}.`);
  });
});

describe('the poster', () => {
  const show = (props) => act(async () => {
    root.render(<DailyFight fight={fight} record={{}} onClose={() => {}} onStart={() => {}} {...props} />);
  });
  const $ = (selector) => container.querySelector(selector);
  const $$ = (selector) => [...container.querySelectorAll(selector)];

  // Every rule in turn, so a night without a look, a figure or a crew cannot
  // go up blank.
  it('is drawn from the fight that will be dealt, whatever the night', async () => {
    const seen = new Set();
    for (let day = 1; seen.size < 7 && day < 120; day += 1) {
      const night = dailyFightFor(new Date(2026, 0, day, 21));
      if (seen.has(night.modifier.id)) continue;
      seen.add(night.modifier.id);
      // A new briefing on that evening, not the last one left open till then.
      vi.setSystemTime(new Date(2026, 0, day, 21));
      await act(async () => { root.render(null); });
      await show({ fight: night });
      const bill = billing(resolveCrew(night.crew, ALL_CARDS));
      const look = lookFor(night.modifier);
      expect($('h2').textContent).toBe(night.modifier.name);
      expect($$('[data-poster-bear]').map((el) => el.dataset.posterBear).sort())
        .toEqual([bill.lead, ...bill.under].map((card) => String(card.id)).sort());
      expect($$('[data-poster-bear] img')).toHaveLength(3);
      expect($('[data-nightly-bill]').textContent).toContain(bill.lead.name);
      expect($('[data-nightly-heading]').textContent).toBe(look.heading);
      expect($('[data-nightly-stamp]').textContent).toBe(look.stamp);
      expect($('[data-rule-line]').textContent).toBe(ruleGlance(night.modifier, bill.lead).line);
      expect($('[data-daily-rules]').textContent).toBe(night.modifier.rules);
    }
    expect(seen.size).toBe(7);
  });

  it('wears the result once the night is sat, and offers no second fight', async () => {
    for (const result of ['win', 'loss']) {
      await show({ record: { dailyKey: fight.key, dailyResult: result, dailyStreak: result === 'win' ? 4 : 0, dailyBest: 4 } });
      expect($('[data-nightly-stamp]').textContent).toBe(NIGHTLY_SHARE.title[result]);
      expect(container.textContent).not.toContain(lookFor(fight.modifier).stamp);
      expect(button('Take the seat')).toBeFalsy();
      expect($('[data-nightly-clock]').textContent).toMatch(/^Next fight in /);
    }
    await show({ record: {} });
    expect($('[data-nightly-clock]').textContent).toMatch(/^Seat closes in /);
  });

  it('lays the run out night by night with its paying nights marked', async () => {
    const record = { dailyKey: previousLocalDate(fight.key), dailyResult: 'win', dailyStreak: 2, dailyBest: 9 };
    await show({ record });
    const nights = $$('[data-night][data-state]');
    expect(nights.map((el) => el.dataset.state)).toEqual(runRow(record, fight.key).map((n) => n.state));
    expect(nights.filter((el) => el.querySelector('[data-pays]')).map((el) => Number(el.dataset.night)))
      .toEqual(runRow(record, fight.key).filter((n) => n.packs).map((n) => n.night));
    expect(nights[2].textContent).toContain('tonight: not played yet. Pays a card pack.');
    expect(cell('Best')).toBe('9');
  });

  it('names the crews to come only once the season has answered', async () => {
    await show();
    const keys = () => $$('[data-coming]').map((el) => el.dataset.coming);
    expect(keys()).toEqual(comingNights(fight.key, null).map((n) => n.key));
    expect($$('[data-coming-crew]')).toHaveLength(0);
    const season = { ...NAUGHTY_LIST_SEASON, status: 'active', starts_at: '2026-10-01T00:00:00Z', ends_at: '2026-12-01T00:00:00Z' };
    await act(async () => { applySeasonSnapshot({ serverNow: '2026-11-06T10:00:00Z', seasons: [], previewId: '' }); });
    expect($$('[data-coming-crew]').map((el) => el.textContent)).toEqual(
      comingNights(fight.key, { loaded: true, serverNow: 'x', seasons: [] }).map((n) => n.crew),
    );
    await act(async () => { applySeasonSnapshot({ serverNow: '2026-11-06T10:00:00Z', seasons: [season], previewId: '' }); });
    expect($$('[data-coming-crew]').map((el) => el.textContent)).toEqual(Array(3).fill(NAUGHTY_CREW.name));
  });
});

// The poster can be open when the player's midnight goes by. App's fight is
// last night's from then on, and App deals the new night at the press.
describe('midnight with the poster up', () => {
  const EVENING = new Date(2026, 11, 22, 23, 59, 50);
  const tonight = dailyFightFor(EVENING);
  const tomorrow = dailyFightFor(new Date(2026, 11, 23, 12));
  const title = () => container.querySelector('h2').textContent;
  const show = (props) => act(async () => {
    root.render(<DailyFight fight={tonight} record={{}} onClose={() => {}} onStart={() => {}} {...props} />);
  });
  const pass = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(EVENING);
    expect(tonight.modifier.id).not.toBe(tomorrow.modifier.id);
  });

  it('counts the last seconds down and then puts the new night up', async () => {
    const onStart = vi.fn();
    await show({ onStart });
    const clock = () => container.querySelector('[data-nightly-clock]').textContent;
    expect(title()).toBe(tonight.modifier.name);
    expect(clock()).toBe('Seat closes in 10s');
    await pass(4_000);
    expect(clock()).toMatch(/^Seat closes in [56]s$/);
    await pass(6_500);
    expect(title()).toBe(tomorrow.modifier.name);
    expect(clock()).toBe('Seat closes in 23h 59m');
    expect(container.textContent).toContain('Midnight has passed. A new fight is up.');
    await pass(DOUBLE_PRESS_MS + 50);
    await act(async () => { button('Take the seat').click(); });
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('gives a player who already sat a seat in the new night', async () => {
    await show({ record: { dailyKey: tonight.key, dailyResult: 'win', dailyStreak: 2, dailyBest: 2 } });
    expect(button('Take the seat')).toBeFalsy();
    await pass(10_100);
    expect(title()).toBe(tomorrow.modifier.name);
    expect(button('Take the seat')).toBeTruthy();
    // Last night's win is what tonight's would carry on.
    expect(cell('Streak')).toBe('2');
    expect(container.querySelector('[data-share-nightly]')).toBeNull();
  });

  it('starts nothing on a press that lands after midnight on the old poster', async () => {
    const onStart = vi.fn();
    await show({ onStart });
    await pass(DOUBLE_PRESS_MS + 50);
    // The clock on the wall moves on with no timer having fired: a laptop
    // that slept through midnight.
    vi.setSystemTime(new Date(2026, 11, 23, 8));
    await act(async () => { button('Take the seat').click(); });
    expect(onStart).not.toHaveBeenCalled();
    expect(title()).toBe(tomorrow.modifier.name);
    // Nor does the second tap of a double tap, on a poster this new.
    await act(async () => { button('Take the seat').click(); });
    expect(onStart).not.toHaveBeenCalled();
    await pass(DOUBLE_PRESS_MS + 50);
    await act(async () => { button('Take the seat').click(); });
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  // Share was there a moment ago, and the seat is where it was.
  it('does not sit a player down whose finger was on Share', async () => {
    const onStart = vi.fn();
    await show({ onStart, record: { dailyKey: tonight.key, dailyResult: 'win', dailyStreak: 2, dailyBest: 2 } });
    expect(container.querySelector('[data-share-nightly]')).toBeTruthy();
    await pass(10_100);
    expect(title()).toBe(tomorrow.modifier.name);
    await act(async () => { button('Take the seat').click(); });
    expect(onStart).not.toHaveBeenCalled();
    await pass(DOUBLE_PRESS_MS + 50);
    await act(async () => { button('Take the seat').click(); });
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  // The dialog's chunk can still be on its way at midnight, holding the fight
  // App dealt it before.
  it('opens on the new night when it was dealt the old one', async () => {
    vi.setSystemTime(new Date(2026, 11, 23, 0, 0, 1));
    await show();
    expect(title()).toBe(tomorrow.modifier.name);
    expect(container.textContent).not.toContain('Midnight has passed');
  });

  it('turns over when a tab left open overnight comes back', async () => {
    await show();
    vi.setSystemTime(new Date(2026, 11, 23, 8));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(title()).toBe(tomorrow.modifier.name);
    expect(localDateKey()).toBe(tomorrow.key);
  });
});
