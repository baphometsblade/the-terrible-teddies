import { describe, expect, it } from 'vitest';
import { COMBAT_CATALOG } from '../combat/catalog.js';
import { toGhostId } from '../social/ghostDeck.js';
import { cardsFor, knownDeck } from './decks.js';

// A brawl is queued with the integers a deck column stores, and the server
// asks knownDeck about those before it deals. It looked them up among the
// catalog's own ids, so a deck with any card from a named set (hd-, ma-, xm-,
// ck-, lo-) was refused at the door.
describe('knownDeck', () => {
  const tens = (ids) => {
    const decks = [];
    for (let i = 0; i < ids.length; i += 10) decks.push(Array.from({ length: 10 }, (_, n) => ids[(i + n) % ids.length]));
    return decks;
  };
  const owned = COMBAT_CATALOG.map((card) => card.id);

  it('takes every card there is, by its own id and by the integer it files as', () => {
    for (const deck of tens(owned)) {
      const filed = deck.map(toGhostId);
      expect(filed.every(Number.isInteger), deck.join()).toBe(true);
      expect(knownDeck(deck), deck.join()).toBeNull();
      expect(knownDeck(filed), filed.join()).toBeNull();
      expect(cardsFor(filed).map((card) => card.id)).toEqual(deck);
    }
  });

  it('counts a card and the integer it files as as copies of one card', () => {
    const rest = [1, 2, 3, 4, 5, 6, 7];
    expect(knownDeck([...rest, 'hd-sash', 191, 8])).toBeNull();
    expect(knownDeck([...rest, 'hd-sash', 191, 191])).toMatch(/Two copies/);
  });

  it('refuses an integer nothing files as', () => {
    const rest = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const used = new Set(owned.map(toGhostId));
    for (const n of [0, 100, 107, 150, 203, 226]) {
      expect(used.has(n)).toBe(false);
      expect(knownDeck([...rest, n]), String(n)).toMatch(/does not serve/);
    }
  });
});
