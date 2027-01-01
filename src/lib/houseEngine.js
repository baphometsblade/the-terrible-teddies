// Difficulty, energy and fatigue for a house fight, keyed by the version
// locked onto the deal. A ticket issued before this field existed replays
// as version 1: the table that was live when those fights were dealt.
// Version 5 is what a new deal is stamped with, once the page asking for it
// says it knows version 5 (sharedHouseEngine). They must not be edited into
// each other — an in-flight log only replays on the version that produced it.

export const LEGACY_HOUSE_ENGINE = 1;
export const HOUSE_ENGINE_VERSION = 5;

// What a page that names no engines is dealt: the live version when a page
// first had to name them.
export const UNNAMED_HOUSE_ENGINE = 2;

const row = (spec) => Object.freeze({
  goonCount: spec.goonCount,
  rarities: Object.freeze(spec.rarities),
  attackMod: spec.attackMod,
  defenseMod: spec.defenseMod,
  healthMod: spec.healthMod,
  energy: spec.energy,
  // His energy by turn, for a crew he rolls himself; the last figure stands for
  // the rest of the fight. Null is `energy` on every turn. See chuckEnergy.
  energyCurve: spec.energyCurve ? Object.freeze(spec.energyCurve) : null,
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

// Version 3 changes Easy, the ghost and one line of the turn (houseBattle.js).
//
// Easy, from the same sim, seeds 1–200: on version 2 Chuck had 1 energy for the
// whole fight and a crew that mostly cost 2, so he passed with cards still in
// his deck on 28% of his turns against the new-player policy and 55% against
// the competent one, and looked broken. His energy now steps to 2 and then 3,
// and he passes on 19% and 4%. The rest of the row pays for it: his creatures
// hit for one less, his crew holds one more of his regulars, and his bar is a
// plain 30. The new-player policy wins 56% (57% before) and the competent one
// still wins every fight.
//
// The ghost on the ladder is another player's saved ten, fought for rating, so
// it is a mirror match: the cards as printed and the player's own 30 health,
// with Normal's energy and mind. On version 2 it was Normal's crew, mods and
// 36 bar included.
const V3 = Object.freeze({
  easy: row({ goonCount: 3, rarities: ['common'], attackMod: -1, defenseMod: 0, healthMod: 0, energy: 1, energyCurve: [1, 2, 2, 3], fatigueFromTurn: 9, swings: 1 }),
  normal: V2.normal,
  hard: V2.hard,
  ladder: row({ ...V2.normal, attackMod: 0, defenseMod: 0, healthMod: 0 }),
});

// Version 4 is the version every bear has a move of its own on (moves.js), and
// Easy pays for it. The new-player policy presses the first button it sees lit
// and wins 53% of seeds 1-400 (56% on version 3); on a 30 bar it won 50%. The
// competent one still wins every Easy, 54% of Normal (50%) and 9% of Hard (3%).
// Chuck's crew leaves its own buttons alone on Easy: see pressMoves.
const V4 = Object.freeze({ ...V3, easy: row({ ...V3.easy, healthMod: -5 }) });

// Version 5 keeps version 4's table. What changes is Chuck's judgement:
// Normal scores the turn instead of playing the top card, and Hard holds a
// buff until a body is down and sets a trap when the face is already low.
// opponentMind.js reads the version off the fight.
const V5 = Object.freeze({ ...V4 });

const TABLES = Object.freeze({ 1: V1, 2: V2, 3: V3, 4: V4, 5: V5 });

/** Whether bears do their own moves on this version. */
export const hasMoves = (engine) => engineVersion(engine) >= 4;

/** Every version this build can play and replay. The page names these when it asks for a deal. */
export const HOUSE_ENGINES = Object.freeze(Object.keys(TABLES).map(Number));

/**
 * The version to deal a page that named `engines`: the highest one both sides
 * know. A tab opened before pages named any is dealt the version it was built
 * on, since it would play a stamp it does not know on version 1.
 */
export function sharedHouseEngine(engines) {
  const shared = (Array.isArray(engines) ? engines : []).filter((engine) => HOUSE_ENGINES.includes(engine));
  return shared.length > 0 ? Math.max(...shared) : UNNAMED_HOUSE_ENGINE;
}

export function engineVersion(engine) {
  const n = Number(engine);
  return TABLES[n] ? n : HOUSE_ENGINE_VERSION;
}

/** Missing, or any version this build does not know, is the legacy table. */
export function engineFromDeal(engine) {
  const n = Number(engine);
  return TABLES[n] ? n : LEGACY_HOUSE_ENGINE;
}

/** Whether a version has a row of its own under this name. Versions 1 and 2 have none for a ghost. */
export function hasDifficulty(engine, difficulty) {
  return Object.keys(TABLES[engineVersion(engine)]).includes(difficulty);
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

/**
 * Chuck's energy for a turn, before the house rule, the night's opening bonus
 * and anything the player cut. `nightly` is the night's rule, or null: a
 * night's crew keeps its printed stats, so nothing there pays for a curve and
 * he stays on the flat figure.
 */
export function chuckEnergy(engine, difficulty, turn, nightly = null) {
  const { energy, energyCurve } = difficultyProfile(engine, difficulty);
  if (!energyCurve || nightly) return energy;
  return energyCurve[Math.min(turn, energyCurve.length) - 1];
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
