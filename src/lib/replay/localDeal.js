// A house fight the board dealt itself still has to replay. The tape walker
// only knows cards a player can own, and Chuck's regulars are not those, so
// a fallback night is packed the same way a server-dealt one is: seed, ids,
// and the house engine's own actions.

import { rewardCatalog } from '../houseCards.js';
import { HOUSE_ENGINE_VERSION } from '../houseEngine.js';

const CATALOG = new Map(rewardCatalog().map((card) => [String(card.id), card]));

/** Catalog rows for a dealt id list, or null when any id is unknown here. */
export function cardsFromReplayCatalog(ids) {
  if (!Array.isArray(ids) || ids.length < 1) return null;
  const cards = [];
  for (const id of ids) {
    const card = CATALOG.get(String(id));
    if (!card) return null;
    cards.push(card);
  }
  return cards;
}

/** A fight seed the house engine can shuffle from. Never 0: that seed is unused. */
export function localFightSeed() {
  const buf = new Uint32Array(1);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(buf);
  else buf[0] = (Math.random() * 0x100000000) >>> 0;
  return (buf[0] >>> 0) || 1;
}

/**
 * The deal a board-dealt house night stores on its replay. Same shape as a
 * locked server deal, so packHouseLog and playHouseLog do not need a second
 * walk. Not a ticket: the account still counts the fight on the unlocked row.
 */
export function localHouseDeal({
  playerIds, opponentIds, difficulty = 'easy', rule = 'standard',
  modifier = null, crew = null, engine = HOUSE_ENGINE_VERSION,
}) {
  if (!cardsFromReplayCatalog(playerIds) || !cardsFromReplayCatalog(opponentIds)) return null;
  return {
    player_ids: [...playerIds],
    opponent_ids: [...opponentIds],
    difficulty: difficulty || 'easy',
    rule: rule || 'standard',
    modifier: modifier || null,
    crew: crew || null,
    engine,
  };
}
