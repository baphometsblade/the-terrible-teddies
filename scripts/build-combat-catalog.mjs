/**
 * Writes src/lib/combat/catalog.js and src/data/cardRarity.js from ALL_CARDS.
 *
 * The edge functions replay a fight from these two, because they cannot import
 * the store. catalog.test.js and houseBattle.test.js fail when they drift.
 *
 * Run: npm run cards:catalog
 */
import { writeFileSync } from 'node:fs';

globalThis.localStorage ??= {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const { ALL_CARDS } = await import('@/stores/gameStore');
const { OPPONENT_GOONS } = await import('@/data/opponentRoster');
const { BOSS_CARD } = await import('@/lib/houseRules');
const { toGhostId } = await import('@/lib/social/ghostDeck');

const rows = ALL_CARDS.map((card) => ({
  id: card.id,
  name: card.name,
  attack: card.attack ?? 0,
  defense: card.defense ?? 0,
  type: card.type,
  cost: card.cost,
  ability: card.ability || 'none',
  effect: card.effect || null,
  amount: card.amount || 0,
  ...(card.interest ? { interest: card.interest } : {}),
  tribe: card.tribe || null,
  filed: toGhostId(card.id),
}));

writeFileSync('src/lib/combat/catalog.js', `// Generated from ALL_CARDS. catalog.test.js fails if a combat field drifts.
export const COMBAT_CATALOG = ${JSON.stringify(rows)};
`);

writeFileSync('src/data/cardRarity.js', `// Joined onto the combat catalog by the reward verifier.
// houseBattle.test / card rarity check fails if a catalog id is missing.
export const CARD_RARITY = Object.freeze(${JSON.stringify(Object.fromEntries([...ALL_CARDS, ...OPPONENT_GOONS, BOSS_CARD].map((card) => [card.id, card.rarity])))});
`);

console.log(`${rows.length} cards written`);
