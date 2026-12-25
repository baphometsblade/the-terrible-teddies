import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';

const { setHouseTitle } = vi.hoisted(() => ({ setHouseTitle: vi.fn() }));
vi.mock('@/utils/supabaseClient', async (importOriginal) => ({ ...(await importOriginal()), setHouseTitle }));

import AchievementWall from './AchievementWall';
import { useGameStore, ACHIEVEMENTS } from '@/stores/gameStore';
import { ACHIEVEMENT_GROUPS } from '@/lib/achievementProgress';
import { titleForAchievement } from '@/lib/titles';

let host;
let root;
const render = (state = {}) => {
  useGameStore.setState(state);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(AchievementWall)));
};
const row = (id) => host.querySelector(`li[data-achievement="${id}"]`);
const byId = (id) => ACHIEVEMENTS.find((a) => a.id === id);

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  setHouseTitle.mockReset();
  useGameStore.setState(useGameStore.getInitialState(), true);
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('the achievement wall', () => {
  it('hangs every achievement once, under its group’s heading', () => {
    render();
    expect(host.querySelectorAll('li')).toHaveLength(ACHIEVEMENTS.length);
    for (const a of ACHIEVEMENTS) expect(row(a.id), a.id).not.toBeNull();
    const sections = [...host.querySelectorAll('section')];
    expect(sections.map((s) => s.querySelector('h4').textContent)).toEqual(ACHIEVEMENT_GROUPS.map((g) => g.name));
    // Each list is named for a screen reader by the heading over it.
    for (const s of sections) expect(document.getElementById(s.getAttribute('aria-labelledby')).textContent).toBe(s.querySelector('h4').textContent);
  });

  it('says how far along an open one is, what it pays and the title it brings', () => {
    render({ totalWins: 37 });
    const li = row('win_50');
    expect(li.querySelector('[data-progress]').textContent).toBe('37 of 50 wins');
    expect(li.querySelector('[data-ring]').dataset.ring).toBe('74%');
    expect(li.textContent).toContain(byId('win_50').description);
    expect(li.textContent).toContain(byId('win_50').locked);
    expect(li.textContent).toContain(`Title: “${titleForAchievement('win_50').name}”`);
    expect(li.textContent).toMatch(/, locked/);
    expect(li.lastElementChild.textContent).toBe(`+${byId('win_50').reward.toLocaleString()}coins`);
  });

  it('gives a finished one its tick, and no count or caption', () => {
    render({ totalWins: 12, completedAchievements: ['first_win', 'win_10'] });
    const li = row('win_10');
    expect(li.querySelector('[data-ring]').dataset.ring).toBe('done');
    expect(li.querySelector('[data-progress]')).toBeNull();
    expect(li.querySelector('[data-locked-caption]')).toBeNull();
    expect(li.textContent).toMatch(/, unlocked/);
    // At the foot of its group, under what is still open.
    const fights = [...li.closest('ul').children].map((el) => el.dataset.achievement);
    expect(fights.slice(-2)).toEqual(['first_win', 'win_10']);
    expect(host.querySelector('section').textContent).toContain(`2 of ${fights.length}`);
  });

  it('keeps the nearest few over the groups, and drops the strip when nothing is under way', () => {
    render({ ownedCards: [], totalWins: 9, totalDamageDealt: 990 });
    const strip = host.querySelector('[data-closest]');
    expect([...strip.querySelectorAll('[data-close]')].map((el) => el.dataset.close)).toEqual(['deal_1000_damage', 'win_10']);
    expect(strip.textContent).toContain('990 of 1,000 damage');
    act(() => useGameStore.setState({ totalWins: 0, totalDamageDealt: 0 }));
    expect(host.querySelector('[data-closest]')).toBeNull();
  });

  it('adds up what it has paid and what is left', () => {
    render({ completedAchievements: ['first_win', 'win_10'] });
    const all = ACHIEVEMENTS.reduce((sum, a) => sum + a.reward, 0);
    const paid = byId('first_win').reward + byId('win_10').reward;
    expect(host.querySelector('[data-book-sum]').textContent)
      .toBe(`${paid.toLocaleString()} coins paid out. ${(all - paid).toLocaleString()} still behind the bar.`);
  });

  it('wears an earned title, tells the account, and takes it off again', () => {
    render({ completedAchievements: ['first_win'] });
    const button = () => row('first_win').querySelector('button');
    expect(button().textContent).toBe('Wear Lucky Bastard');
    act(() => button().click());
    expect(useGameStore.getState().equippedTitle).toBe('lucky');
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(button().textContent).toBe('Wearing Lucky Bastard');
    act(() => button().click());
    expect(useGameStore.getState().equippedTitle).toBeNull();
    expect(setHouseTitle.mock.calls).toEqual([['lucky'], [null]]);
    // Nothing to press on a title that has not been earned.
    expect(row('win_50').querySelector('button')).toBeNull();
  });
});
