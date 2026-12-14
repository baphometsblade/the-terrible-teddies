// The catalog the reward edge function deals from. The combat catalog is the
// stat source; rarity is joined from the card table. Goons and Donna are not
// in that catalog and a player deck cannot be made of them.

import { COMBAT_CATALOG } from './combat/catalog.js';
import { CARD_RARITY } from '../data/cardRarity.js';
import { OPPONENT_GOONS } from '../data/opponentRoster.js';
import { BOSS_CARD } from './houseRules.js';

export function rewardCatalog() {
  const rows = COMBAT_CATALOG.map((card) => ({
    ...card,
    rarity: CARD_RARITY[String(card.id)] || 'common',
  }));
  return [...rows, ...OPPONENT_GOONS, { ...BOSS_CARD, rarity: BOSS_CARD.rarity || 'legendary' }];
}
