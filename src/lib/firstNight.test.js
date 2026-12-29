import { describe, expect, it } from 'vitest';
import { SHOP_ITEMS } from '@/stores/gameStore';
import { FIRST_NIGHT_COPY, FIRST_NIGHT_LINE_MAX, FIRST_NIGHT_TITLE_MAX, firstNightSteps, tutorialDue } from './firstNight';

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
  it('stays down while the tutorial is due, and leaves once the three are done', () => {
    expect(firstNightSteps({ ...fresh, tutorialCompleted: false })).toBeNull();
    expect(ids(fresh)).toEqual(['fight', 'stool', 'pack']);
    expect(firstNightSteps({
      ...fresh, totalBattles: 1, lastLoginDate: 'x', packOpens: 1,
    })).toBeNull();
  });

  // A guest who played a practice hand and then signed up has sat a fight
  // and never seen the tutorial: the checklist, not the nine steps.
  it('shows for a player who has sat a fight without finishing the tutorial', () => {
    const steps = firstNightSteps({ ...fresh, tutorialCompleted: false, totalBattles: 1 });
    expect(steps?.map((step) => step.id)).toEqual(['fight', 'stool', 'pack']);
    expect(steps.find((s) => s.id === 'fight').done).toBe(true);
    expect(firstNightSteps({ ...fresh, tutorialCompleted: false, totalBattles: 0 })).toBeNull();
  });

  it('owes the tutorial only to a player who has neither finished it nor sat a fight', () => {
    expect(tutorialDue({ tutorialCompleted: false, totalBattles: 0 })).toBe(true);
    expect(tutorialDue({ tutorialCompleted: false })).toBe(true);
    expect(tutorialDue({ tutorialCompleted: false, totalBattles: 1 })).toBe(false);
    expect(tutorialDue({ tutorialCompleted: true, totalBattles: 0 })).toBe(false);
    expect(tutorialDue({ tutorialCompleted: true, totalBattles: 5 })).toBe(false);
    expect(tutorialDue()).toBe(true);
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

  // A new account starts with a pack, and the stool hands it more. The step
  // went on asking for coins to buy one, above a tile saying "Open 1".
  it('sends a player who holds a pack to open it, not to earn one', () => {
    const note = (held) => firstNightSteps({ ...fresh, coins: 0, ...held }).find((s) => s.id === 'pack').note;
    expect(note({ cardPacks: 1 })).toBe('You have one. Get its top off.');
    expect(note({ cardPacks: 2, premiumPacks: 1 })).toBe('You have 3. Get the top off one.');
    for (const held of [{ cardPacks: 1 }, { premiumPacks: 1 }, { legendaryPacks: 1 }, { cardPacks: 9999 }]) {
      expect(note(held)).not.toMatch(/coin|win/i);
      expect(note(held).length).toBeLessThanOrEqual(56);
      expect(note(held)).not.toMatch(/!/);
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
