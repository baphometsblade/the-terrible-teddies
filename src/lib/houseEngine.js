// Difficulty, energy and fatigue for a house fight, keyed by the version
// locked onto the deal. A ticket issued before this field existed replays
// as version 1: the table that was live when those fights were dealt.
// Version 2 is what a new deal is stamped with. The two must not be edited
// into each other — an in-flight log only replays on the version that
// produced it.

export const LEGACY_HOUSE_ENGINE = 1;
export const HOUSE_ENGINE_VERSION = 2;

const row = (spec) => Object.freeze({
  goonCount: spec.goonCount,
  rarities: Object.freeze(spec.rarities),
  attackMod: spec.attackMod,
  defenseMod: spec.defenseMod,
  healthMod: spec.healthMod,
  energy: spec.energy,
  // Empty-deck fatigue waits until this turn. Null keeps the old rule:
  // the first draw the keg cannot make already hurts.
  fatigueFromTurn: spec.fatigueFromTurn,
  // How many ready creatures swing. Null is the whole wave.
  swings: spec.swings ?? null,
});

const V1 = Object.freeze({
  easy: row({ goonCount: 5, rarities: ['common', 'uncommon'], attackMod: -1, defenseMod: -1, healthMod: -5, energy: 2, fatigueFromTurn: null }),
  normal: row({ goonCount: 4, rarities: ['common', 'uncommon', 'rare'], attackMod: 0, defenseMod: 0, healthMod: 0, energy: 3, fatigueFromTurn: null }),
  hard: row({ goonCount: 2, rarities: ['rare', 'epic', 'legendary'], attackMod: 1, defenseMod: 1, healthMod: 5, energy: 4, fatigueFromTurn: null }),
});

// Tuned from scripts/house-sim.mjs, seeds 1–60, starter deck.
// Easy was a keg: the new-player policy won 3 of 60, and 49 of those losses
// were fatigue. Empty-deck fatigue now waits until turn 9, Chuck swings with
// one creature, and he has the energy for a single cheap card. That policy
// wins about 57% of seeds 1–60. Normal was the other way: a competent player
// won 50 of 60 (83%). Chuck's crew is rarer, his creatures hit harder, his bar is
// 36, and he has energy for a real turn, which lands that policy at 50% on
// the same seeds. Hard keeps the sharper mind, a 40 bar, and one more energy,
// and that same player wins about 5%. Easy's one swing is his hardest ready bear.
const V2 = Object.freeze({
  easy: row({ goonCount: 2, rarities: ['common'], attackMod: 0, defenseMod: 0, healthMod: -5, energy: 1, fatigueFromTurn: 9, swings: 1 }),
  normal: row({ goonCount: 3, rarities: ['uncommon', 'rare', 'epic'], attackMod: 1, defenseMod: 0, healthMod: 6, energy: 4, fatigueFromTurn: null }),
  hard: row({ goonCount: 2, rarities: ['rare', 'epic', 'legendary'], attackMod: 1, defenseMod: 1, healthMod: 10, energy: 5, fatigueFromTurn: null }),
});

const TABLES = Object.freeze({ 1: V1, 2: V2 });

export function engineVersion(engine) {
  const n = Number(engine);
  return TABLES[n] ? n : HOUSE_ENGINE_VERSION;
}

/** Missing, or any version this build does not know, is the legacy table. */
export function engineFromDeal(engine) {
  const n = Number(engine);
  return TABLES[n] ? n : LEGACY_HOUSE_ENGINE;
}

export function difficultyProfile(engine, difficulty) {
  const table = TABLES[engineVersion(engine)] || TABLES[HOUSE_ENGINE_VERSION];
  return table[difficulty] || table.normal;
}

export function liveDifficultyConfig() {
  const table = TABLES[HOUSE_ENGINE_VERSION];
  return Object.freeze({
    easy: table.easy,
    normal: table.normal,
    hard: table.hard,
  });
}

export function liveEnergy() {
  const table = TABLES[HOUSE_ENGINE_VERSION];
  return {
    easy: table.easy.energy,
    normal: table.normal.energy,
    hard: table.hard.energy,
  };
}

/**
 * Whether this draw hurts. A nightly clock still forces it. Otherwise an
 * empty keg hurts, unless this engine version waits until `profileFrom`.
 */
export function fatigueDue({ deckEmpty, turn, nightlyFrom, profileFrom }) {
  if (Number.isFinite(nightlyFrom) && turn >= nightlyFrom) return true;
  if (!deckEmpty) return false;
  if (Number.isFinite(profileFrom) && turn < profileFrom) return false;
  return true;
}

/**
 * Easy sends one bear. It is the hardest hit he has ready, not whichever
 * body happens to be standing on the left, so a 0-attack spare cannot
 * spend the swing. No cap (null) is the whole wave, in the order given.
 */
export function capSwings(swingers, cap) {
  if (!Number.isFinite(cap) || !swingers || swingers.length <= cap) return swingers || [];
  const ranked = swingers
    .map((card, index) => ({ card, index }))
    .sort((a, b) => (b.card.attack || 0) - (a.card.attack || 0) || a.index - b.index);
  const keep = new Set(ranked.slice(0, cap).map((row) => row.card));
  return swingers.filter((card) => keep.has(card));
}
