import { describe, expect, it } from 'vitest';
import { DAILY_REWARDS } from '@/stores/gameStore';
import { weekCoinBonus } from './loginStreak';
import { plaqueBonus } from './plaques';
import { DAILY_CARD_SUBSTITUTE, effectiveDailyGrant, prizeWords, tomorrowLine } from './nextStool';

const rowAfter = (day) => DAILY_REWARDS[day % DAILY_REWARDS.length];

describe('tomorrow’s stool', () => {
  it('names the next row of the daily table, and wraps the seventh onto the first', () => {
    for (let day = 1; day <= DAILY_REWARDS.length; day++) {
      const row = rowAfter(day);
      expect(tomorrowLine(day, DAILY_REWARDS)).toBe(`Tomorrow: ${prizeWords(row)}.`);
      expect(prizeWords(row)).toContain(String(row.coins));
    }
    expect(tomorrowLine(2, DAILY_REWARDS)).not.toMatch(/!/);
  });

  it('pays a card the collection cannot draw as coins, and adds the streak bonus', () => {
    const cardDay = DAILY_REWARDS.find((row) => row.cards > 0);
    const blocked = effectiveDailyGrant({ reward: cardDay, streak: 1, availableCards: 0 });
    expect(blocked.cards).toBe(0);
    expect(blocked.substitutedCards).toBe(cardDay.cards);
    expect(blocked.coins).toBe(cardDay.coins + cardDay.cards * DAILY_CARD_SUBSTITUTE);
    const day = DAILY_REWARDS.indexOf(cardDay);
    const current = day === 0 ? DAILY_REWARDS.length : day;
    expect(tomorrowLine(current, DAILY_REWARDS, { streak: 1, availableCards: 0 }))
      .toBe(`Tomorrow: ${prizeWords(blocked)}.`);

    const streak = 8;
    const first = DAILY_REWARDS[0];
    const later = effectiveDailyGrant({ reward: first, streak, availableCards: 99, plaqueCoins: plaqueBonus(['plaque_10']) });
    expect(later.coins).toBe(first.coins + weekCoinBonus(first.coins, streak) + plaqueBonus(['plaque_10']));
  });

  it('says a single prize as one noun, and nothing when the table is empty', () => {
    expect(prizeWords({ coins: 1, gems: 0, cards: 0, packs: 0 })).toBe('1 coin');
    expect(prizeWords({ packs: 1 })).toBe('1 card pack');
    expect(prizeWords({})).toBe('');
    expect(tomorrowLine(3, [])).toBe('');
  });
});
