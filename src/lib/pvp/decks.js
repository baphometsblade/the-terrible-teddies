import { COMBAT_CATALOG } from '../combat/catalog.js';
import { deckKey } from '../deck.js';
import { deckProblem } from '../social/ladder.js';

// A deck is stored, queued and sent as integers (toGhostId), so the check has to
// know the number a prefixed card files as (ma-1 files as 151) as well as the
// id the player owns it by; listing only the ids refused every one of them.
const KNOWN = new Set(COMBAT_CATALOG.flatMap((card) => (card.filed != null ? [card.id, card.filed] : [card.id])));
const BY_ID = new Map(COMBAT_CATALOG.map((card) => [card.id, card]));
const BY_FILED = new Map();
for (const card of COMBAT_CATALOG) {
  if (card.filed != null && !BY_ID.has(card.filed)) BY_FILED.set(card.filed, card);
}

/** A sentence when the deck cannot be queued, or null when it can. */
export const knownDeck = (ids) => deckProblem(ids, KNOWN);

/** Catalog rows in deck order. Accepts catalog ids and the integers a deck column stores. */
export const cardsFor = (ids) => {
  const cards = [];
  for (let i = 0; i < ids.length; i += 1) {
    const raw = ids[i];
    let card = BY_ID.get(raw);
    const filed = typeof raw === 'number'
      ? raw
      : (typeof raw === 'string' && /^[1-9]\d*$/.test(raw) ? Number(raw) : null);
    if (!card && filed != null) card = BY_ID.get(filed) || BY_FILED.get(filed);
    if (!card) return null;
    cards.push(card);
  }
  return cards;
};

/**
 * A cloud save, when there is one, must actually contain this deck.
 * No save on the account yet means the shape check is all the server can do.
 * Gems are not consulted.
 */
export const saveAllows = (save, ids) => {
  if (!save || typeof save !== 'object') return true;
  const owned = new Set(Array.isArray(save.ownedCards) ? save.ownedCards : []);
  for (let i = 0; i < ids.length; i += 1) {
    if (!owned.has(ids[i])) return false;
  }
  const key = deckKey(ids);
  const lists = [save.currentDeck];
  const saved = Array.isArray(save.savedDecks) ? save.savedDecks : [];
  for (let i = 0; i < saved.length; i += 1) lists.push(saved[i] && saved[i].cards);
  return lists.some((list) => Array.isArray(list) && deckKey(list) === key);
};
