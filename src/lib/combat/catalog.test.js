import { describe, expect, it } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { cardsFor } from '@/lib/pvp/decks';
import { toGhostId } from '@/lib/social/ghostDeck';
import { COMBAT_CATALOG } from './catalog.js';

const pick = (card) => ({
  id: card.id,
  name: card.name,
  attack: card.attack || 0,
  defense: card.defense || 0,
  type: card.type,
  cost: card.cost || 0,
  ability: card.ability || 'none',
  effect: card.effect || null,
  amount: card.amount || 0,
  tribe: card.tribe || null,
  interest: card.interest || 0,
});

describe('combat catalog', () => {
  it('matches the live card list field for field', () => {
    expect(COMBAT_CATALOG.map(pick)).toEqual(ALL_CARDS.map(pick));
  });

  it('keeps every filed ladder id, including Morning After', () => {
    // cardsFor resolves a stored integer deck through `filed`. A regen that
    // writes null there drops the card from Pub Brawl and PvP.
    const filed = new Map();
    for (const card of COMBAT_CATALOG) {
      expect(card.filed, `${card.id} lost its filed id`).toEqual(expect.any(Number));
      expect(card.filed, String(card.id)).toBe(toGhostId(card.id));
      expect(filed.has(card.filed), `filed id ${card.filed} reused by ${card.id}`).toBe(false);
      filed.set(card.filed, card.id);
    }
    for (let n = 1; n <= 10; n += 1) {
      expect(filed.get(150 + n)).toBe(`ma-${n}`);
    }
    for (let n = 1; n <= 25; n += 1) {
      expect(String(filed.get(200 + n))).toMatch(/^lg-/);
    }
    expect(cardsFor([151, 152, 153, 154, 155, 156, 157, 158, 159, 160]).map((card) => card.id))
      .toEqual(['ma-1', 'ma-2', 'ma-3', 'ma-4', 'ma-5', 'ma-6', 'ma-7', 'ma-8', 'ma-9', 'ma-10']);
  });
});
