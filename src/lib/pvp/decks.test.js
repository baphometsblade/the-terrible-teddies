import { describe, expect, it } from 'vitest';
import { COMBAT_CATALOG } from '../combat/catalog.js';
import { toGhostId } from '../social/ghostDeck.js';
import { DECK_SIZE, MAX_CARD_ID } from '../social/ladder.js';
import { cardsFor, knownDeck } from './decks.js';

const NOT_SERVED = 'That deck has a card the bar does not serve.';

// Plain numbered cards to make up the rest of a deck; each card is used once,
// so no filler trips the two-copy rule.
const FILLERS = COMBAT_CATALOG.filter((card) => typeof card.id === 'number');

function deckAround(card) {
  const rest = FILLERS.filter((filler) => filler.id !== card.id).slice(0, DECK_SIZE - 1);
  return [card.id, ...rest.map((filler) => filler.id)];
}

// What pvp-queue and pvp-invite actually receive: PubBrawl files every id
// through toGhostId, and the server turns each into a number.
const asSent = (ids) => ids.map((id) => Number(toGhostId(id)));

describe('the server check of a Pub Brawl deck', () => {
  it('serves every card of the catalogue, however the deck is sent', () => {
    const refused = [];
    for (const card of COMBAT_CATALOG) {
      const ids = deckAround(card);
      const sent = asSent(ids);
      if (knownDeck(ids) !== null) refused.push(`${card.id} as owned`);
      if (knownDeck(sent) !== null) refused.push(`${card.id} as sent (${sent[0]})`);
      const cards = cardsFor(sent);
      if (!cards || cards[0] !== card) refused.push(`${card.id} does not resolve from ${sent[0]}`);
    }
    expect(refused).toEqual([]);
  });

  it('fields the cards that file under another number (the seasonal and named sets)', () => {
    const filed = COMBAT_CATALOG.filter((card) => card.filed != null && card.filed !== card.id);
    // The sets this guards exist, or the test above would be proving nothing.
    expect(filed.length).toBeGreaterThan(0);
    for (const card of filed) {
      expect(knownDeck(asSent(deckAround(card)))).toBeNull();
    }
  });

  it('still refuses a card the catalogue does not file', () => {
    const served = new Set(COMBAT_CATALOG.flatMap((card) => [card.id, card.filed]));
    let stranger = 1;
    while (served.has(stranger)) stranger += 1;
    // The catalogue leaves gaps below the ceiling, and the check must see them.
    expect(stranger).toBeLessThanOrEqual(MAX_CARD_ID);
    const base = deckAround(COMBAT_CATALOG[0]);
    expect(knownDeck([stranger, ...base.slice(1)])).toBe(NOT_SERVED);
    expect(knownDeck([0, ...base.slice(1)])).toBe(NOT_SERVED);
    expect(knownDeck([MAX_CARD_ID + 1, ...base.slice(1)])).toBe(NOT_SERVED);
  });

  it('keeps the two-copy rule for a filed card', () => {
    const card = COMBAT_CATALOG.find((row) => row.filed != null && row.filed !== row.id);
    const sent = asSent(deckAround(card));
    const [one, ...rest] = sent;
    const twice = [one, one, ...rest.slice(1)];
    const thrice = [one, one, one, ...rest.slice(2)];
    expect(knownDeck(twice)).toBeNull();
    expect(knownDeck(thrice)).toBe('Two copies of a card is the house limit.');
  });
});
