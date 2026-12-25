import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import Slate from './Slate';
import { ALL_CARDS, useGameStore } from '@/stores/gameStore';
import { deckKey, FIGHT_LOG_MAX, RATE_MIN_FIGHTS } from '@/lib/fightLog';
import { BEAR_LINES, EMPTY_SLATE, NO_BEAR_LINE } from '@/lib/slateLines';

let host;
let root;
const draw = (state) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  if (root) act(() => root.unmount());
  host?.remove();
  useGameStore.setState(state);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(Slate)));
};
const all = (selector) => [...host.querySelectorAll(selector)];
const one = (selector) => host.querySelector(selector);
const figure = (label) => {
  const [value, note] = one(`[data-figure="${label}"]`).querySelectorAll('dd');
  return [value.textContent, note.textContent];
};

// Fights a minute apart, oldest first, ending on an ordinary evening.
const END = Math.floor(new Date(2026, 9, 14, 21, 40).getTime() / 1000);
const log = (results, more = () => ({})) => [...results].map((r, i) => ({
  t: END - (results.length - 1 - i) * 60, w: r === 'W' ? 1 : 0, m: 'house', d: 'normal', n: 8, h: r === 'W' ? 12 : 0, ...more(i, r),
}));

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
});

describe('a clean slate', () => {
  it('says what goes up there, and draws ten places for it', () => {
    draw({ fightLog: [] });
    const board = one('[data-slate="empty"]');
    expect(board.textContent).toContain(EMPTY_SLATE.plain);
    expect(all('[data-pips] > li')).toHaveLength(10);
    // Empty places are drawn and not read: a list of ten nothings is noise.
    expect(all('[data-pips] > li:not([aria-hidden="true"])')).toHaveLength(0);
    expect(all('[data-split], [data-fights], [data-figure]')).toHaveLength(0);
  });

  it('tells a save older than the slate where its other fights are, and nobody else', () => {
    draw({ fightLog: [], totalBattles: 0 });
    expect(one('[data-slate-older]')).toBeNull();
    draw({ fightLog: [], totalBattles: 61 });
    expect(one('[data-slate-older]').textContent).toBe(EMPTY_SLATE.older);
  });

  it('is what a slate full of rubbish reads as', () => {
    draw({ fightLog: [null, 'x', { t: 'yesterday' }, 7] });
    expect(one('[data-slate="empty"]')).not.toBeNull();
  });
});

describe('the last ten', () => {
  it('are the last ten and no more, oldest first, and a letter as well as a colour', () => {
    draw({ fightLog: log('LLLWWLWLWLWWL') });
    expect(all('[data-pip]').map((p) => p.dataset.pip)).toEqual([...'WWLWLWLWWL'].map((r) => (r === 'W' ? 'won' : 'lost')));
    expect(all('[data-pip] > [aria-hidden]').map((p) => p.textContent).join('')).toBe('WWLWLWLWWL');
    expect(all('[data-pip] > .sr-only').map((p) => p.textContent).slice(0, 3)).toEqual(['Won', 'Won', 'Lost']);
    expect(figure('Form')).toEqual(['Lost the last one', '6 of the last 10 won']);
  });
});

describe('a win rate', () => {
  it(`waits for ${RATE_MIN_FIGHTS} fights, and gives the count until then`, () => {
    draw({ fightLog: log('W'.repeat(RATE_MIN_FIGHTS - 1)) });
    expect(figure('Win rate')).toEqual([`${RATE_MIN_FIGHTS - 1} of ${RATE_MIN_FIGHTS - 1}`, 'won, too few for a rate']);
    expect(host.textContent).not.toMatch(/%/);
    draw({ fightLog: log('W'.repeat(RATE_MIN_FIGHTS - 1) + 'L') });
    expect(figure('Win rate')).toEqual(['80%', '4 won of 5']);
  });

  it('is split by difficulty and by kind of fight, each with its count, and only what was fought', () => {
    const rows = [
      ...log('WWWLL', () => ({ d: 'easy' })),
      ...log('WL', () => ({ d: 'hard', m: 'nightly' })),
      // A ladder fight has no difficulty: it is in one split and not the other.
      ...log('W', () => ({ d: undefined, m: 'ladder' })),
    ];
    draw({ fightLog: rows });
    const parts = (i) => [...all('[data-split]')[i].querySelectorAll('[data-part]')].map((p) => p.textContent);
    expect(parts(0)).toEqual(['Easy3 of 5 won60%', 'Hard1 of 2 won']);
    expect(parts(1)).toEqual(['House fights3 of 5 won60%', 'Nightly fight1 of 2 won', 'Ladder1 of 1 won']);
  });

  it('follows the deck in hand', () => {
    const mine = [3, 1, 2];
    const rows = log('WWWWLLL', (i) => ({ k: deckKey(i < 5 ? mine : [9, 9, 9]) }));
    draw({ fightLog: rows, currentDeck: [1, 2, 3], savedDecks: [{ name: 'Fluff', cards: [2, 3, 1] }] });
    expect(figure('Your deck now')).toEqual(['80%', '4 won of 5. Fluff']);
    draw({ fightLog: rows, currentDeck: [4, 5, 6], savedDecks: [] });
    expect(figure('Your deck now')).toEqual(['Untried', 'not in these fights']);
  });
});

describe('the bear that wins you fights', () => {
  it('is the one named best in most of the wins, drawn as its card and named in words', () => {
    const [first, second] = ALL_CARDS.filter((c) => c.type !== 'special' && c.type !== 'trap');
    draw({ fightLog: log('WWWLLLL', (i) => ({ b: i < 2 ? first.id : second.id })) });
    const bear = one('[data-slate-bear]');
    expect(bear.querySelector('p').textContent).toBe(first.name);
    expect(bear.textContent).toContain('Best bear in 2 wins');
    expect(BEAR_LINES).toContain(one('[data-bear-line]').textContent);
    // The picture is hidden: the name beside it is the content.
    expect(bear.firstElementChild.getAttribute('aria-hidden')).toBe('true');
  });

  it('is nobody yet when no win has one, or its card has left the game', () => {
    draw({ fightLog: log('WWL') });
    expect(one('[data-slate-bear]').textContent).toContain(NO_BEAR_LINE);
    draw({ fightLog: log('WWL', () => ({ b: 'no-such-bear' })) });
    expect(one('[data-slate-bear]').textContent).toContain(NO_BEAR_LINE);
    expect(all('[data-fight]')[0].textContent).not.toContain('Best bear');
  });
});

describe('the fights themselves', () => {
  const button = () => one('[data-fights] button');

  it('come newest first in plain words, with the rule, the bear and at most two remarks', () => {
    const bear = ALL_CARDS[0];
    draw({ fightLog: log('WWWWWWL', (i) => (i === 6
      ? { q: 1, h: 17, n: 13, d: 'hard' } : { b: bear.id, n: 3, h: 30, r: i === 5 ? 'boss' : undefined })) });
    const rows = all('[data-fight]').map((r) => r.textContent);
    expect(rows).toHaveLength(7);
    expect(rows[0]).toContain('Gave up against Chuck on Hard on turn 13 with 17 health left.');
    expect(rows[1]).toContain('Beat Chuck on Normal in 3 turns with 30 health left.');
    expect(rows[1]).toMatch(new RegExp(` · Best bear: ${bear.name}`));
    expect(rows[2]).toContain(`Best bear: ${bear.name}`);
    expect(rows[2]).not.toContain(' · ');
    expect(all('[data-aside]')).toHaveLength(2);
  });

  it('stop at ten, and the rest are one press away and back', () => {
    draw({ fightLog: log('WL'.repeat(FIGHT_LOG_MAX / 2)) });
    expect(all('[data-fight]')).toHaveLength(10);
    const before = all('[data-aside]').map((a) => a.textContent);
    expect(button().textContent).toBe(`Show all ${FIGHT_LOG_MAX} fights`);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    act(() => button().click());
    expect(all('[data-fight]')).toHaveLength(FIGHT_LOG_MAX);
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(all('[data-aside]').map((a) => a.textContent)).toEqual(before);
    act(() => button().click());
    expect(all('[data-fight]')).toHaveLength(10);
  });

  it('need no button when they all fit', () => {
    draw({ fightLog: log('WLWLWLWLWL') });
    expect(all('[data-fight]')).toHaveLength(10);
    expect(button()).toBeNull();
  });

  it('say one fight in the singular', () => {
    draw({ fightLog: log('W') });
    expect(one('[data-fights] p').textContent).toBe('Your last fight');
    expect(host.textContent).not.toMatch(/\b1 fights\b/);
  });
});

describe('the busiest night', () => {
  it('counts a night past midnight, and is none until two fights share one', () => {
    const at = (d, h) => Math.floor(new Date(2026, 9, d, h, 5).getTime() / 1000);
    const row = (t, w) => ({ t, w, m: 'house', d: 'easy' });
    draw({ fightLog: [row(at(10, 20), 1), row(at(11, 23), 1), row(at(12, 1), 0), row(at(12, 2), 1), row(at(13, 21), 1)] });
    const [night, note] = figure('Busiest night');
    expect(night).toMatch(/11/);
    expect(note).toBe('3 fights, 2 won');
    draw({ fightLog: [row(at(10, 20), 1), row(at(11, 20), 1)] });
    expect(figure('Busiest night')).toEqual(['None yet', 'no night with two fights']);
  });
});
