import { describe, expect, it } from 'vitest';
import { SHOP_ITEMS } from '@/stores/gameStore';
import { FIRST_NIGHT_COPY, FIRST_NIGHT_LINE_MAX, FIRST_NIGHT_TITLE_MAX, firstNightSteps } from './firstNight';

const fresh = {
  tutorialCompleted: true,
  totalBattles: 0,
  packOpens: 0,
  level: 1,
  lastLoginDate: null,
  coins: 500,
};

const ids = (state) => firstNightSteps(state)?.map((step) => step.id);

describe('the first night', () => {
  it('stays down until the tutorial is finished, and leaves once the three are done', () => {
    expect(firstNightSteps({ ...fresh, tutorialCompleted: false })).toBeNull();
    expect(ids(fresh)).toEqual(['fight', 'stool', 'pack']);
    expect(firstNightSteps({
      ...fresh, totalBattles: 1, lastLoginDate: 'x', packOpens: 1,
    })).toBeNull();
  });

  it('stops crib-sheeting a regular', () => {
    expect(firstNightSteps({ ...fresh, totalBattles: 3 })).toBeNull();
    expect(firstNightSteps({ ...fresh, level: 3 })).toBeNull();
    expect(ids({ ...fresh, totalBattles: 2, level: 2 })).toEqual(['fight', 'stool', 'pack']);
    expect(firstNightSteps({ ...fresh, totalBattles: 2 }).find((s) => s.id === 'fight').done).toBe(true);
  });

  it('marks the stool from a claim, and tells a funded wallet the gems do not help', () => {
    const claimed = firstNightSteps({ ...fresh, lastLoginDate: 'Wed Dec 02 2026' });
    expect(claimed.find((s) => s.id === 'stool').done).toBe(true);
    const price = SHOP_ITEMS.find((item) => item.id === 'pack_1').price;
    const rich = firstNightSteps({ ...fresh, coins: price });
    const poor = firstNightSteps({ ...fresh, coins: price - 1 });
    expect(rich.find((s) => s.id === 'pack').note).toBe('You have the coins. Gems do not buy a better card.');
    expect(poor.find((s) => s.id === 'pack').note).toBe('Win fights for the coins. Gems do not buy a better card.');
    for (const step of firstNightSteps(fresh)) {
      expect(step.label.length).toBeLessThanOrEqual(24);
      expect(step.note.length).toBeLessThanOrEqual(56);
      expect(`${step.label} ${step.note}`).not.toMatch(/!/);
    }
  });

  it('keeps the heading and the line inside the panel', () => {
    expect(FIRST_NIGHT_COPY.title.length).toBeLessThanOrEqual(FIRST_NIGHT_TITLE_MAX);
    expect(FIRST_NIGHT_COPY.line.length).toBeLessThanOrEqual(FIRST_NIGHT_LINE_MAX);
    expect(`${FIRST_NIGHT_COPY.title} ${FIRST_NIGHT_COPY.line}`).not.toMatch(/!/);
    expect(FIRST_NIGHT_COPY.title).toBe(FIRST_NIGHT_COPY.title.trim());
    expect(FIRST_NIGHT_COPY.line).toBe(FIRST_NIGHT_COPY.line.trim());
  });
});
