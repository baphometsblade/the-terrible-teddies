import { describe, expect, it } from 'vitest';
import { DAILY_REWARDS } from '@/stores/gameStore';
import { prizeWords, tomorrowLine } from './nextStool';

describe('tomorrow’s stool', () => {
  it('names the next row of the daily table, and wraps the seventh onto the first', () => {
    expect(tomorrowLine(1, DAILY_REWARDS)).toBe('Tomorrow: 75 coins and 1 card.');
    expect(tomorrowLine(2, DAILY_REWARDS)).toBe('Tomorrow: 100 coins and 5 gems.');
    expect(tomorrowLine(4, DAILY_REWARDS)).toBe('Tomorrow: 150 coins and 1 card pack.');
    expect(tomorrowLine(6, DAILY_REWARDS)).toBe('Tomorrow: 300 coins, 25 gems and 2 card packs.');
    expect(tomorrowLine(7, DAILY_REWARDS)).toBe(`Tomorrow: ${prizeWords(DAILY_REWARDS[0])}.`);
    expect(tomorrowLine(7, DAILY_REWARDS)).toBe('Tomorrow: 50 coins.');
  });

  it('says a single prize as one noun, and nothing when the table is empty', () => {
    expect(prizeWords({ coins: 1, gems: 0, cards: 0, packs: 0 })).toBe('1 coin');
    expect(prizeWords({ packs: 1 })).toBe('1 card pack');
    expect(prizeWords({})).toBe('');
    expect(tomorrowLine(3, [])).toBe('');
    expect(tomorrowLine(2, DAILY_REWARDS)).not.toMatch(/!/);
  });
});
