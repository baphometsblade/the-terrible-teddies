import { describe, expect, it } from 'vitest';
import { cardsFor, knownDeck } from './decks.js';

// Pub Brawl queues the filed integers, not the catalog ids. knownDeck runs
// before cardsFor, so a filed alias has to pass the same check a catalog id does.
const FILED = [201, 204, 205, 206, 217, 221, 191, 192, 151, 1];

describe('knownDeck', () => {
  it('accepts filed legacy ids and a filed id from an earlier prefixed set', () => {
    expect(knownDeck(FILED)).toBeNull();
    expect(cardsFor(FILED).map((card) => card.id)).toEqual([
      'lg-cuddle', 'lg-butler', 'lg-pillow', 'lg-gossip', 'lg-stiff', 'lg-nap',
      'hd-sash', 'hd-veil', 'ma-1', 1,
    ]);
  });

  it('still accepts the catalog ids those integers stand for', () => {
    expect(knownDeck(['lg-cuddle', 'lg-butler', 'lg-pillow', 'lg-gossip', 'lg-stiff', 'lg-nap', 'hd-sash', 'hd-veil', 'ma-1', 1])).toBeNull();
  });

  it('rejects an integer that is not a catalog id or a filed alias', () => {
    expect(knownDeck([1, 2, 3, 4, 5, 6, 7, 8, 9, 226])).toMatch(/does not serve/);
    expect(knownDeck([1, 2, 3, 4, 5, 6, 7, 8, 9, 107])).toMatch(/does not serve/);
  });
});
