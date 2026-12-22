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
