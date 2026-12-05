import { describe, expect, it } from 'vitest';
import {
  BONUS_EVERY, DIMINISHED_RATE, PITY_EVERY, SELLBACK_FULL_CAP, SELLBACK_RATE,
} from './packEconomy';
import { ordinal, packHouseLine, pityProgressLine, pityRuleLine, pityState } from './pityCopy';

describe('pity, as the shop has to say it', () => {
  it('counts quiet packs up to the floor, then the next one is the rare', () => {
    expect(pityState(0)).toEqual({ dry: 0, left: PITY_EVERY, due: false, every: PITY_EVERY });
    expect(pityState(1)).toMatchObject({ dry: 1, left: PITY_EVERY - 1, due: false });
    expect(pityState(PITY_EVERY - 2)).toMatchObject({ due: false, left: 2 });
    expect(pityState(PITY_EVERY - 1)).toMatchObject({ due: true, left: 1 });
    // A counter past the floor still means the next quiet pack, not "15 packs".
    expect(pityState(PITY_EVERY + 5)).toMatchObject({ due: true, dry: PITY_EVERY - 1 });
    expect(pityState(-3).dry).toBe(0);
    expect(pityState('nope').dry).toBe(0);
  });

  it('promises a rare, and only on the quiet pack that reaches the floor', () => {
    expect(pityProgressLine(0)).toBe(`A rare is guaranteed within ${PITY_EVERY} quiet packs.`);
    expect(pityProgressLine(7)).toBe('7 quiet packs since a rare or better. A rare is guaranteed within 3 more quiet packs.');
    expect(pityProgressLine(1)).toContain('1 quiet pack since');
    expect(pityProgressLine(PITY_EVERY - 1)).toBe('The next quiet pack guarantees a rare.');
    expect(pityProgressLine(40)).toBe('The next quiet pack guarantees a rare.');
    for (const line of [pityProgressLine(0), pityProgressLine(7), pityProgressLine(9)]) {
      expect(line).not.toMatch(/!/);
      expect(line.toLowerCase()).not.toContain('epic');
      expect(line.toLowerCase()).not.toContain('legendary');
    }
  });

  it('posts the floor and the bonus from the roll, not from a neighbouring string', () => {
    expect(ordinal(BONUS_EVERY)).toBe('6th');
    expect(ordinal(11)).toBe('11th');
    expect(ordinal(23)).toBe('23rd');
    const rule = pityRuleLine();
    expect(rule).toContain(`${PITY_EVERY} quiet packs`);
    expect(rule).toContain(`Every ${ordinal(BONUS_EVERY)} pack`);
    expect(rule).not.toMatch(/!/);
    const house = packHouseLine();
    expect(house).toContain(`${Math.round(SELLBACK_RATE * 100)}%`);
    expect(house).toContain(SELLBACK_FULL_CAP.toLocaleString());
    expect(house).toContain(Math.abs(DIMINISHED_RATE * 2 - SELLBACK_RATE) < 1e-9 ? 'half of that' : `${Math.round(DIMINISHED_RATE * 100)}%`);
    expect(house).toContain(rule);
    expect(house).toContain('Gem packs use the same numbers.');
  });
});
