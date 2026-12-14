// Builds Chuck's opponent deck for a battle. Extracted from GameBoard.jsx so
// the deck varies fight-to-fight instead of being the same hardcoded 8 goons
// forever — and so the composition logic is pure and unit-testable.
import { ALL_CARDS } from '@/stores/gameStore';
import { collectiblePool } from '@/lib/seasons';
import {
  CREW_NAMES, DIFFICULTY_CONFIG, OPPONENT_DECK_SIZE, OPPONENT_GOONS,
} from '@/data/opponentRoster';

export {
  CREW_NAMES, DIFFICULTY_CONFIG, OPPONENT_GOONS, OPPONENT_HEALTH_MOD_BY_DIFFICULTY,
} from '@/data/opponentRoster';

// Fisher-Yates using an injectable rng so callers can seed determinism.
const shuffle = (arr, rng) => {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

const sample = (pool, n, rng) => shuffle(pool, rng).slice(0, Math.max(0, n));

/**
 * Build one battle's opponent deck. Pure and seedable — pass `rng` (a
 * `() => number` in [0,1)) for deterministic tests; defaults to `Math.random`
 * for real play. Never imports React or touches app state.
 *
 * Deck = `goonCount` of Chuck's 7 named regulars (random subset) + the rest
 * drawn from the catalog (`ALL_CARDS`, `type === 'action'`, filtered to the
 * difficulty's rarity band and to seasons the server has marked active) = 8
 * cards total. Catalog cards are reused as-is —
 * their art already exists — just copied (never mutating ALL_CARDS) and
 * stamped with a unique `instanceId`, the same convention GameBoard already
 * uses for the player's deck (`o-<id>-<idx>`).
 *
 * Difficulty modifier scope: the attack/defense deltas are applied to EVERY
 * card in the deck, catalog cards included, not just the goons. This is a
 * deliberate choice: if only the goons were modified, a "hard" fight that
 * happens to draw mostly catalog rares would field weaker stats than an
 * "easy" fight's boosted goons, making the difficulty setting feel inverted
 * on a bad roll. Applying the delta uniformly keeps the promise "hard hits
 * harder" true regardless of which pool contributed a given card.
 *
 * Edge-case guards: if a rarity band is too thin to fill the catalog quota,
 * the catalog filter widens to every action card. If the deck is still short
 * of 8 (only possible if the catalog were smaller than the shortfall, which
 * it never is today), extra goons (repeats allowed) top it up so callers can
 * always rely on exactly 8 cards. `instanceId`s stay unique in every case
 * because they're stamped by array position, not by card id.
 *
 * @param {'easy'|'normal'|'hard'} difficulty
 * @param {() => number} [rng] injectable RNG in [0,1), defaults to Math.random
 * @returns {{ cards: object[], crewName: string }}
 */
export const buildOpponentDeck = (difficulty, rng = Math.random) => {
  const config = DIFFICULTY_CONFIG[difficulty] || DIFFICULTY_CONFIG.normal;
  const { goonCount, rarities, attackMod, defenseMod } = config;

  const goonPool = sample(OPPONENT_GOONS, Math.min(goonCount, OPPONENT_GOONS.length), rng);

  // Seasonal ids stay out until open_card_pack says the season is active.
  // The widened fallback uses the same pool, so a thin rarity band cannot
  // pull them back in.
  const live = collectiblePool(ALL_CARDS);
  let catalogPool = live.filter((c) => c.type === 'action' && rarities.includes(c.rarity));
  const neededCatalog = OPPONENT_DECK_SIZE - goonPool.length;
  if (catalogPool.length < neededCatalog) {
    catalogPool = live.filter((c) => c.type === 'action');
  }
  const catalogCards = sample(catalogPool, Math.min(neededCatalog, catalogPool.length), rng);

  const combined = [...goonPool, ...catalogCards];
  // Extremely defensive top-up: only reachable if the catalog itself were
  // smaller than the deck size, which it isn't (41 action cards today).
  let guard = 0;
  while (combined.length < OPPONENT_DECK_SIZE && guard < OPPONENT_DECK_SIZE * 4) {
    combined.push(OPPONENT_GOONS[Math.floor(rng() * OPPONENT_GOONS.length)]);
    guard += 1;
  }

    // Stamp mods + instanceId (by position, before the final shuffle) so
    // instanceIds stay unique even if a repeat goon was pushed by the guard
    // above. Copies every card — ALL_CARDS and OPPONENT_GOONS are never mutated.
    const withModsAndInstance = combined.map((card, idx) => ({
      ...card,
      // Clamp the difficulty deltas. Defense floors at 1: it is the HP pool,
      // and an unclamped easy-mode -1 turned any def-1 card into a 0-HP
      // creature that entered play already dead. Attack floors at 1, not 0:
      // easy's -1 turned every 1-attack common (Coupon Carl, Ashtray Annie,
      // Feral Tim) into a bear that swung and changed nothing, which reads
      // as a broken hit rather than an easier fight. The ease is the lower
      // defense, the smaller health bar, and the softer rarity band.
      attack: Math.max(1, card.attack + attackMod),
      defense: Math.max(1, card.defense + defenseMod),
      instanceId: `o-${card.id}-${idx}`,
    }));

  const cards = shuffle(withModsAndInstance, rng);
  const crewName = CREW_NAMES[Math.floor(rng() * CREW_NAMES.length)];

  return { cards, crewName };
};
