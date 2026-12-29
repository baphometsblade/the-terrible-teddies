// The deal a ladder ghost fight locks. Pure. The reward edge function and
// the board both read it, so a ghost deck is the snapshot on the match,
// never a list the client invented at the end.
//
// No Supabase client. Deno loads this file.

import { HOUSE_DECK_MAX, HOUSE_DECK_MIN } from './houseDeal.js';
import { engineVersion, hasDifficulty, HOUSE_ENGINE_VERSION } from './houseEngine.js';
import { cardsFromIds } from './social/ghostDeck.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function asId(value) {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && value.length > 0 && value.length <= 40) return value;
  return null;
}

/**
 * `verify` when the server locked a ghost snapshot. `legacy` when it did
 * not, which is the client-attested report the old bundle still sends.
 * @param {{ opponent_ids?: unknown, match_id?: unknown } | null | undefined} deal
 */
export function ladderResultPath(deal) {
  if (!deal || !Array.isArray(deal.opponent_ids) || deal.opponent_ids.length === 0) return 'legacy';
  if (typeof deal.match_id !== 'string' || !UUID.test(deal.match_id)) return 'legacy';
  return 'verify';
}

/**
 * The object `lock_reward_deal` stores. `ghostDeck` is the integer snapshot
 * on the ladder match. `playerIds` is the deck the player sat down with.
 * Opponent ids are catalog ids derived here, so verify can derive them
 * again from the same snapshot. `engine` is the version the deal is stamped
 * with. From version 3 a ghost has a row of its own (houseEngine.js): a mirror
 * match. Before it, it was Normal's.
 * @param {{ matchId?: unknown, playerIds?: unknown[], ghostDeck?: unknown[], catalog?: object[], engine?: number }} args
 */
export function prepareLadderDeal({ matchId, playerIds, ghostDeck, catalog, engine = HOUSE_ENGINE_VERSION }) {
  const version = engineVersion(engine);
  const match = typeof matchId === 'string' ? matchId.toLowerCase() : '';
  if (!UUID.test(match)) return { ok: false, reason: 'match' };
  const ids = [];
  for (const raw of playerIds || []) {
    const id = asId(raw);
    if (id == null) return { ok: false, reason: 'deck' };
    ids.push(id);
  }
  if (ids.length < HOUSE_DECK_MIN || ids.length > HOUSE_DECK_MAX) return { ok: false, reason: 'deck' };
  const known = new Map((catalog || []).map((card) => [String(card.id), card]));
  if (ids.some((id) => !known.has(String(id)))) return { ok: false, reason: 'deck' };

  const filed = [];
  for (const raw of ghostDeck || []) {
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isInteger(n)) return { ok: false, reason: 'deck' };
    filed.push(n);
  }
  if (filed.length !== 10) return { ok: false, reason: 'deck' };
  const ghosts = cardsFromIds(filed, catalog || []);
  if (ghosts.length !== filed.length) return { ok: false, reason: 'deck' };

  return {
    ok: true,
    deal: {
      player_ids: ids,
      opponent_ids: ghosts.map((card) => card.id),
      match_id: match,
      difficulty: hasDifficulty(version, 'ladder') ? 'ladder' : 'normal',
      rule: 'standard',
      nightly: null,
      modifier: null,
      ghost_deck: filed,
      // A ticket locked before this field existed has no engine, and the
      // replay reads that absence as engine 1.
      engine: version,
    },
  };
}
