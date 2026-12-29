import { describe, expect, it } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { ABILITY_RULES, abilityLabel } from './abilities';
import { cardMatchesQuery } from './cardQuery';

const find = (query) => ALL_CARDS.filter((card) => cardMatchesQuery(card, query));

describe('cardMatchesQuery', () => {
  it('matches everything on a blank query', () => {
    expect(find('')).toHaveLength(ALL_CARDS.length);
    expect(find('   ')).toHaveLength(ALL_CARDS.length);
  });

  // A card prints its ability by the house's name for it. That word typed into
  // the search box has to find the cards that carry it, and the engine's own
  // key for it (which the rules text is written in) still does.
  it.each(Object.keys(ABILITY_RULES))('finds every card that prints %s, by the word on the card', (ability) => {
    const carriers = ALL_CARDS.filter((card) => card.ability === ability).map((card) => card.id);
    expect(carriers.length).toBeGreaterThan(0);
    const byLabel = find(abilityLabel(ability)).map((card) => card.id);
    const byKey = find(ability).map((card) => card.id);
    for (const id of carriers) {
      expect(byLabel, `"${abilityLabel(ability)}" misses card ${id}`).toContain(id);
      expect(byKey).toContain(id);
    }
  });
});
