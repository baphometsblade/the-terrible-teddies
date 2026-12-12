// Which cards an account may field in a rated game.
//
// The server decides this from what it can show, not from what the client
// says. Three kinds of evidence, strongest first:
//
//   1. The starter set, which every account holds.
//   2. The pack ledger (pack_owned): a row per card that a pack the server
//      rolled (settle_pack_open) handed over. No client role can write it.
//   3. The save's ownedCards. Alone it proves nothing: put_player_save takes
//      any JSON the player sends, so "I own cards 1 to 200" is one request
//      away. It is believed only as far as an honest account could have come
//      by cards the server never saw.
//
// An honest account holds a card with no ledger row by two routes, and
// pvpOwnership.test.js scans the source for a third and fails if it finds
// one:
//
//   - A Battle Pass tier. The client hands over a fixed card per tier, rolls
//     nothing, and tells the server nothing, so there is no row to find.
//     PASS_CARD_IDS lists them; a pass card the save claims is accepted.
//   - The daily login. It draws unowned cards at random, `cards` a day from
//     the seven-day table, and nothing on the server sees the draw. How many
//     such cards an account can hold is bounded by how many days it has had,
//     and the server does know that (auth's created_at, which a player's
//     requests cannot write). That bound is the allowance.
//
// Everything else a player earns pays coins, gems, XP or packs, and a pack
// opened while signed in is rolled by the server and ledgered.
//
// THE ALLOWANCE (claimAllowance). A daily claim is refused for a local
// calendar date it has already paid, so an account claims at most once per
// date its device showed. A device's offset from UTC is anywhere from -12h to
// +14h and a player can change it (travel, a clock setting), so over an
// account's life L the local time it showed spans L + 26h, and a span touches
// at most floor(span / 24h) + 2 dates. The most the table can have paid over
// that many consecutive dates is dailyCardCeiling: a search over every
// pattern of claiming and missing nights (a streak can be kept, shielded
// across one missed night, or broken and restarted), run through the real
// resolveLogin so that retuning the streak rules or the table retunes the
// bound with them. That number is K. There is no flat slack on top of it: a
// new account is exactly as unverified as the table says. K is 1 for an
// account made this minute, 3 for one a day old, and passes a deck's ten
// cards at about ten days, past which the save is believed whole.
//
// A deck is accepted when the cards in it that only the save vouches for
// (not starters, not ledgered, not pass cards) number no more than K. The
// count is per deck, not per save, on purpose: a false refusal of an honest
// player costs more than the cheating it would stop, so a save that holds more
// such cards than the allowance (locally rolled packs, below) still fields K
// of them instead of none.
//
// WHAT THIS DOES NOT STOP.
//   - A pass card is free to claim: no server fact says who bought the pass.
//     Six of the nine are among the ten strongest cards in the game.
//   - An account past the allowance's reach (about ten days) is believed
//     whole, and making accounts ahead of time is cheap. The fix that ends
//     this is for the server to grant the daily and pass cards itself and
//     write them to pack_owned, after which the allowance and PASS_CARD_IDS
//     can go.
//   - A device clock moved, forward or back, to a date it has not claimed on
//     claims the daily reward again. The allowance counts the dates an honest
//     clock shows in the account's real lifetime, so it cannot see that, and
//     it is the same forgery with more steps.
//   - The ledger is only as strong as settle_pack_open, which rolls and
//     ledgers for any signed-in caller: it checks a rate limit and a storage
//     cap (which wins raise, and a win is the client's word, paced by
//     tickets), never that the caller holds a pack. A forger can fill
//     pack_owned with the server's own rolls within days, or at once by
//     buying the Storage unlock. Gating that function on a pack balance is
//     the money server's to do; this module reads whatever the ledger holds.
//   - A pack the client rolled locally (the roll was unreachable, so the
//     client falls back) is in the save and in no ledger. A young account
//     that opened such packs fields up to K of those cards and is refused for
//     more, until it is old enough.
//
// Pure: no Deno, no network, nothing but the two tables and the streak rules it
// reads. pvp.ts reads the facts and calls judgeDeck.

import { DAILY_REWARDS } from "../../../src/lib/dailyRewardTable.js";
import { resolveLogin } from "../../../src/lib/loginStreak.js";
import { BUNDLED_SEASON_IDS } from "../../../src/data/seasonsCatalog.js";

/** What every new account holds (the store's initialState.ownedCards). */
export const STARTER_IDS = Object.freeze(["1", "2", "3", "4", "5", "6", "30", "31", "40", "41", "42"]);

/**
 * The cards the Battle Pass's tiers hand over (BATTLE_PASS_REWARDS, either
 * track). They are the only fixed grants, so they are named; the daily
 * login's cards are random, so they are counted (claimAllowance).
 */
export const PASS_CARD_IDS = Object.freeze(["7", "19", "20", "21", "62", "65", "66", "68", "69"]);

/**
 * What a refused deck is told. Plain on purpose: a refusal states what is
 * true and what to do about it, and the one a player can do nothing about
 * (the season) says so.
 */
export const DECK_REFUSALS = Object.freeze({
  "not-owned": "That deck has a card you do not own.",
  "out-of-season": "That deck has a seasonal card that is out of season.",
  unverified: "The house cannot confirm you own every card in that deck. Swap some out.",
});

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// UTC-12 to UTC+14, the widest pair of offsets a clock can show.
const OFFSET_SPREAD_MS = 26 * HOUR_MS;

/**
 * The most local calendar dates a device could have shown over an account's
 * life, and so the most daily claims it could have made.
 * @param {number} ageMs how long ago the account was made
 */
export function claimDateCeiling(ageMs) {
  if (!Number.isFinite(ageMs)) throw new RangeError("An account's age has to be a finite number of milliseconds.");
  return Math.floor((Math.max(0, ageMs) + OFFSET_SPREAD_MS) / DAY_MS) + 2;
}

const CYCLE = DAILY_REWARDS.length;
// resolveLogin cannot tell a gap of three nights from a longer one.
const GAP_CAP = 3;

// A day of the search is a local midnight; only the gaps between them matter.
const dateAt = (index) => new Date(2026, 0, 1 + index);
// Position in the week (the streak modulo the cycle, which is all the day and
// the shield refill read), shields banked, and nights since the last claim
// (0 for none yet).
const keyOf = (position, shields, gap) => `${position}/${shields}/${gap}`;
const fromKey = (key) => {
  const [position, shields, gap] = key.split("/").map(Number);
  return { position, shields, gap };
};

// bestByDates[n] is the most cards n consecutive dates can pay. The search
// extends one date at a time and keeps what it has, so asking for ten days
// and then for ten years costs the ten years once.
const bestByDates = [0];
let frontier = new Map([[keyOf(0, 0, 0), 0]]);

function extend() {
  const index = bestByDates.length - 1;
  const today = dateAt(index);
  const next = new Map();
  const keep = (key, cards) => {
    if (!next.has(key) || next.get(key) < cards) next.set(key, cards);
  };
  for (const [key, cards] of frontier) {
    const { position, shields, gap } = fromKey(key);
    // Miss the date.
    keep(keyOf(position, shields, gap === 0 ? 0 : Math.min(GAP_CAP, gap + 1)), cards);
    // Claim on it, as the store would.
    const resolved = resolveLogin({
      streakShields: shields,
      consecutiveLogins: position,
      lastLoginDate: gap === 0 ? null : dateAt(index - gap).toDateString(),
    }, today, CYCLE);
    keep(
      keyOf(resolved.streak % CYCLE, resolved.shields, 1),
      cards + DAILY_REWARDS[resolved.day - 1].cards,
    );
  }
  frontier = next;
  bestByDates.push(Math.max(...next.values()));
}

/**
 * The most cards the daily table can have paid across `dates` consecutive
 * local calendar dates, over every pattern of claiming and missing them.
 * @param {number} dates
 */
export function dailyCardCeiling(dates) {
  if (!Number.isFinite(dates)) throw new RangeError("A run of dates has to be a finite count.");
  const wanted = Math.max(0, Math.floor(dates));
  while (bestByDates.length <= wanted) extend();
  return bestByDates[wanted];
}

/**
 * K: how many cards with no ledger row and no place in the pass an account
 * this old can honestly hold.
 * @param {number} ageMs how long ago the account was made
 */
export function claimAllowance(ageMs) {
  return dailyCardCeiling(claimDateCeiling(ageMs));
}

/**
 * Whether an account this old can honestly hold `count` such cards. It stops
 * adding dates as soon as the answer is yes, which for a deck's worth of
 * cards is within two weeks of dates, so an old account costs what a young
 * one does.
 * @param {number} ageMs
 * @param {number} count
 */
export function allowsClaims(ageMs, count) {
  const dates = claimDateCeiling(ageMs);
  for (let n = 1; n <= dates; n += 1) {
    if (dailyCardCeiling(n) >= count) return true;
  }
  return false;
}

/**
 * Whether a card can be fielded in the season the server reports: an
 * evergreen card always, a seasonal one only while its season is active. A
 * card is seasonal if this build bundles it or the snapshot lists it, so a
 * snapshot that lists no season still keeps the bundled ones out. A snapshot
 * that could not be read is not answered here: judgeDeck fails the request
 * for a deck that holds a bundled seasonal card, before it asks.
 * @param {string} id
 * @param {{ card_ids?: unknown[], status?: string }[]} seasons
 */
export function inPool(id, seasons) {
  let seasonal = BUNDLED_SEASON_IDS.has(id);
  let active = false;
  for (const season of Array.isArray(seasons) ? seasons : []) {
    if (!(season.card_ids || []).map(String).includes(id)) continue;
    seasonal = true;
    if (season.status === "active") active = true;
  }
  return !seasonal || active;
}

const idsOf = (list) => (Array.isArray(list) ? list.map(String) : []);
// The id a card is stored under and, for the ones the ladder files under an
// integer, the number it travels as. A save written either way counts.
const keysOf = (card) => {
  const id = String(card.id);
  return card.filed != null && String(card.filed) !== id ? [id, String(card.filed)] : [id];
};

const refusal = (reason) => ({ ok: false, reason, message: DECK_REFUSALS[reason] });

/**
 * Decide a deck. Nothing here throws a refusal: a failure to learn the age
 * (the caller's `accountAgeMs` rejecting) rejects the whole call, and so does
 * a season snapshot that could not be read when the deck holds a seasonal
 * card, so a read that failed is a retryable error and never a "you do not
 * own that" or an "out of season".
 *
 * @param {object} facts
 * @param {{ id: string | number, filed?: number | null }[]} facts.cards the deck, resolved from the catalog
 * @param {unknown} facts.claimed save.ownedCards, as the client wrote it
 * @param {unknown} facts.ledger the card ids pack_owned lists for the account
 * @param {{ card_ids?: unknown[], status?: string }[] | null} facts.seasons the
 *   server's season snapshot (an empty list when no season is on the books),
 *   or null when the read failed. Only a deck that holds one of this build's
 *   seasonal cards needs it, so any other deck is decided without it
 * @param {() => Promise<number>} facts.accountAgeMs asked only when more of a
 *   deck's cards rest on the save alone than even a new account may hold, so
 *   a deck of starters, ledgered and pass cards costs no lookup
 * @returns {Promise<{ ok: boolean, reason: string | null, message: string | null }>}
 */
export async function judgeDeck({ cards, claimed, ledger, seasons, accountAgeMs }) {
  const evidence = new Set([...STARTER_IDS, ...idsOf(ledger)]);
  const claims = new Set(idsOf(claimed));
  const pass = new Set(PASS_CARD_IDS);
  const unverified = new Set();
  for (const card of cards) {
    const keys = keysOf(card);
    if (keys.some((key) => evidence.has(key))) continue;
    if (!keys.some((key) => claims.has(key))) return refusal("not-owned");
    if (keys.some((key) => pass.has(key))) continue;
    unverified.add(String(card.id));
  }
  // A snapshot that could not be read is not one that lists no season: judged
  // on it, an honest holder's seasonal card would be called out of season for a
  // read that failed, so the request fails and is tried again. A deck with no
  // bundled seasonal card never needed the snapshot.
  if (seasons === null && cards.some((card) => BUNDLED_SEASON_IDS.has(String(card.id)))) {
    throw new Error("season snapshot unavailable");
  }
  if (cards.some((card) => !inPool(String(card.id), seasons))) return refusal("out-of-season");
  // An account made this minute is already allowed some cards, so the age is
  // asked only for a deck that has more than that.
  const needed = unverified.size;
  if (needed > 0 && !allowsClaims(0, needed) && !allowsClaims(await accountAgeMs(), needed)) {
    return refusal("unverified");
  }
  return { ok: true, reason: null, message: null };
}
