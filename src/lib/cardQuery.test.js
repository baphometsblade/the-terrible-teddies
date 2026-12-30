import { describe, expect, it } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { ABILITY_RULES, abilityLabel } from './abilities';
import { cardMatchesQuery } from './cardQuery';
import { KIND_LABELS, moveFor, moveKind } from './moves';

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

  // Nearly every bear has a move of its own, so its name is a way to ask for
  // that bear.
  const bears = ALL_CARDS.filter((card) => moveFor(card));

  it('finds a bear by the name of its move, however the apostrophe is typed', () => {
    expect(bears.length).toBeGreaterThan(100);
    const curly = bears.filter((card) => moveFor(card).name.includes("'"));
    expect(curly.length).toBeGreaterThan(0);
    for (const card of bears) {
      const { name } = moveFor(card);
      for (const typed of [name, name.toLowerCase(), name.replaceAll("'", '\u2019')]) {
        expect(find(typed), `"${typed}" misses ${card.name}`).toContain(card);
      }
    }
  });

  it.each(Object.keys(KIND_LABELS))('finds every bear with a move of the kind %s, and no trap or special', (kind) => {
    const found = find(kind);
    const holders = bears.filter((card) => moveKind(moveFor(card)) === kind);
    expect(holders.length).toBeGreaterThan(0);
    for (const card of holders) expect(found, `"${kind}" misses ${card.name}`).toContain(card);
    // Anything else it finds says the word in its own print.
    for (const card of found.filter((c) => !holders.includes(c))) {
      expect(`${card.name} ${card.description}`.toLowerCase(), card.name).toContain(kind);
    }
  });

  it('finds an activated move by its price', () => {
    const dear = bears.filter((card) => moveFor(card).cost === 2);
    expect(dear.length).toBeGreaterThan(0);
    expect(find('activated, 2 energy')).toEqual(dear);
  });
});
