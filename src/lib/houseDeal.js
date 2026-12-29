// The opponent set a verified house fight is dealt from. Pure. No game
// store and no Supabase client, so the reward edge function can import it.
//
// The set is the cards, not the order. createHouseFight shuffles it with
// the fight seed. Both sides then share one order.

import { BUNDLED_SEASON_IDS } from '../data/seasonsCatalog.js';
import {
  CREW_NAMES, DIFFICULTY_CONFIG, OPPONENT_DECK_SIZE, OPPONENT_GOONS,
} from '../data/opponentRoster.js';
import { CREWS, MODIFIERS, dailyFightFor } from './dailyFight.js';
import { LEGACY_WAVE, pageHasCard } from '../data/legacyWave.js';
import { NAUGHTY_CREW } from '../data/naughtyList.js';
import { HOUSE_RULES } from './houseRules.js';
import { difficultyProfile, engineVersion, HOUSE_ENGINE_VERSION } from './houseEngine.js';

export const HOUSE_STARTER_IDS = Object.freeze([1, 6, 30, 40, 9, 8, 7, 41, 13, 11]);
const HOUSE_ONLY = new Set([101, 102, 103, 104, 105, 106, 108, 109]);
const RULES = new Set(HOUSE_RULES.map((rule) => rule.id));
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const HOUSE_DECK_MIN = 5;
export const HOUSE_DECK_MAX = 30;

const shuffle = (arr, rng) => {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

const sample = (pool, n, rng) => shuffle(pool, rng).slice(0, Math.max(0, n));

/**
 * Cards a sampled crew may use. A bundled or season-listed id stays out
 * until a season row is active. `seasons` is `{ status, card_ids }[]`.
 */
export function fightPool(catalog, seasons = []) {
  const listed = new Set();
  const active = new Set();
  for (const season of seasons) {
    const ids = season?.card_ids || [];
    const on = season?.status === 'active';
    for (const id of ids) {
      listed.add(id);
      if (on) active.add(id);
    }
  }
  return (catalog || []).filter((card) => {
    if (!card) return false;
    const seasonal = BUNDLED_SEASON_IDS.has(card.id) || listed.has(card.id);
    return !seasonal || active.has(card.id);
  });
}

/**
 * Eight ids and a crew name. `rng` is `() => number` in [0, 1). The ids are
 * the pre-shuffle set: named regulars first, then the catalog fill.
 */
export function rollOpponentIds(catalog, difficulty, rng, engine = HOUSE_ENGINE_VERSION) {
  const config = difficultyProfile(engineVersion(engine), difficulty) || difficultyProfile(engineVersion(engine), 'normal');
  const goonPool = sample(OPPONENT_GOONS, Math.min(config.goonCount, OPPONENT_GOONS.length), rng);
  const live = (catalog || []).filter((card) => card && card.type === 'action');
  let band = live.filter((card) => config.rarities.includes(card.rarity));
  const needed = OPPONENT_DECK_SIZE - goonPool.length;
  if (band.length < needed) band = live;
  const fill = sample(band, Math.min(needed, band.length), rng);
  const combined = [...goonPool, ...fill];
  let guard = 0;
  while (combined.length < OPPONENT_DECK_SIZE && guard < OPPONENT_DECK_SIZE * 4) {
    combined.push(OPPONENT_GOONS[Math.floor(rng() * OPPONENT_GOONS.length)]);
    guard += 1;
  }
  const crewName = CREW_NAMES[Math.floor(rng() * CREW_NAMES.length)];
  return { ids: combined.map((card) => card.id), crewName };
}

function mulberry(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function asId(value) {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && value.length > 0 && value.length <= 40) return value;
  return null;
}

/**
 * The deal the server locks onto a ticket. `seed` is the fight seed the
 * SQL function drew. The opponent set uses a different stream so shuffling
 * the fight does not depend on how the set was sampled. `waves` is what the
 * page says it carries: one from before a wave is dealt none of its cards,
 * since it could not build that fight and the result would go unpaid.
 * @param {{
 *   seed: number,
 *   playerIds?: unknown[],
 *   difficulty?: string,
 *   rule?: string,
 *   nightlyKey?: string | null,
 *   catalog?: object[],
 *   seasons?: { status?: string, card_ids?: string[] }[],
 *   now?: Date,
 *   engine?: number,
 *   waves?: unknown,
 * }} args
 * @returns {{ ok: true, deal: object, nightly: object | null } | { ok: false, reason: string }}
 */
export function prepareHouseDeal({
  seed,
  playerIds,
  difficulty = 'normal',
  rule = 'standard',
  nightlyKey = null,
  catalog,
  seasons = [],
  now = new Date(),
  engine = HOUSE_ENGINE_VERSION,
  waves = [LEGACY_WAVE],
}) {
  const version = engineVersion(engine);
  const diff = DIFFICULTY_CONFIG[difficulty] ? difficulty : null;
  if (!diff) return { ok: false, reason: 'difficulty' };
  if (!RULES.has(rule)) return { ok: false, reason: 'rule' };
  const ids = [];
  for (const raw of playerIds || []) {
    const id = asId(raw);
    if (id == null) return { ok: false, reason: 'deck' };
    if (HOUSE_ONLY.has(id) || HOUSE_ONLY.has(Number(id))) return { ok: false, reason: 'deck' };
    ids.push(id);
  }
  if (ids.length < HOUSE_DECK_MIN || ids.length > HOUSE_DECK_MAX) return { ok: false, reason: 'deck' };
  const known = new Map((catalog || []).map((card) => [String(card.id), card]));
  if (ids.some((id) => !known.has(String(id)))) return { ok: false, reason: 'deck' };

  let nightly = null;
  let opponentIds;
  let crewName;
  if (nightlyKey != null && nightlyKey !== '') {
    if (typeof nightlyKey !== 'string' || !DAY.test(nightlyKey)) return { ok: false, reason: 'nightly' };
    const [year, month, day] = nightlyKey.split('-').map(Number);
    const asked = new Date(year, month - 1, day, 12, 0, 0);
    if (Number.isNaN(asked.getTime()) || Math.abs(asked.getTime() - now.getTime()) > 36 * 60 * 60 * 1000) {
      return { ok: false, reason: 'nightly' };
    }
    const live = (seasons || []).some((season) => season?.status === 'active');
    const fight = dailyFightFor(asked, live ? NAUGHTY_CREW : null);
    if (fight.key !== nightlyKey) return { ok: false, reason: 'nightly' };
    opponentIds = [...fight.crew.cards];
    crewName = fight.crew.name;
    nightly = fight.modifier;
    if (opponentIds.some((id) => !known.has(String(id)))) return { ok: false, reason: 'crew' };
  } else {
    const pool = fightPool(catalog, seasons).filter((card) => pageHasCard(waves, card.id));
    const set = rollOpponentIds(pool, diff, mulberry((seed >>> 0) ^ 0x9E3779B9), version);
    opponentIds = set.ids;
    crewName = set.crewName;
  }

  return {
    ok: true,
    deal: {
      player_ids: ids,
      opponent_ids: opponentIds,
      difficulty: diff,
      rule: nightly ? 'standard' : rule,
      nightly: nightly ? nightlyKey : null,
      modifier: nightly ? nightly.id : null,
      crew: crewName,
      engine: version,
    },
    nightly,
  };
}

const sameCards = (dealt, asked) => (dealt || []).map(String).join() === (asked || []).map(String).join();

/**
 * Whether a locked deal is of the fight that was asked for. A ticket is handed
 * back for 15 seconds after it was opened, whatever it is asked for next: a
 * Nightly opened straight after a house fight was dealt that fight again, with
 * its plain crew, and a deck changed in between was ignored. The board and
 * verify-house-reward both ask this, so it takes the same words either way.
 */
export function isWhatWasAsked(deal, ask) {
  if (!sameCards(deal.player_ids, ask.player_ids)) return false;
  if (ask.kind === 'ladder') return deal.match_id === String(ask.match_id).toLowerCase();
  // A Nightly is dealt on the plain house rule, whatever is chalked up.
  return deal.difficulty === ask.difficulty
    && (deal.nightly || null) === (ask.nightly || null)
    && (ask.nightly ? true : deal.rule === ask.rule);
}

export function lookupCards(catalog, ids) {
  const known = new Map((catalog || []).map((card) => [String(card.id), card]));
  const cards = [];
  for (const id of ids || []) {
    const card = known.get(String(id));
    if (!card) return null;
    cards.push(card);
  }
  return cards;
}

export { CREWS, MODIFIERS };
