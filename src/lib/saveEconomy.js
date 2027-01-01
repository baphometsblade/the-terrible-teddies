// The cloud save's economy rules. The database enforces these in
// supabase/migrations/20261215200000_server_save_economy.sql. This module is
// the same rules in plain JS so the clamp, the timestamps and the tamper
// verdicts can be tested without Postgres, and so the client can lay the
// server's corrected fields back onto the local save.
//
// The HMAC key never leaves the database. A mac the client sends is only
// compared with the mac the server already stored.

export const CLOCK_SKEW_MS = 10 * 60 * 1000;
export const DATE_SKEW_DAYS = 1;
export const COINS_PER_GEM = 60;
export const COIN_PACK_PRICE = 160;
export const PREMIUM_PACK_GEMS = 4;
export const LEGENDARY_PACK_GEMS = 8;
export const PREMIUM_PASS_GEMS = 500;
export const BATTLE_XP_ROOM = 50;
export const CARD_ID_MAX = 512;
export const SAVE_WRITES_PER_WINDOW = 30;
export const SAVE_WRITE_WINDOW_SECS = 60;

export const TILL_NOTICE = 'The house corrected the till. What you keep is what this account has earned.';
export const TILL_BUSY = 'The till is busy. This save will try again in a moment.';

export const ECONOMY_FIELDS = Object.freeze([
  'coins', 'gems', 'gemDebt', 'lastSyncedServerGems', 'pendingGemCharges',
  'xp', 'level', 'seasonXP',
  'ownedCards', 'cardStars',
  'cardPacks', 'premiumPacks', 'legendaryPacks',
  'decksUnlocked', 'storageUnlocked', 'bonusDeckSlot', 'instantOpen',
  'hasBattlePassPremium', 'unlockedCosmetics',
  'coinDoublerExpiresAt',
]);

export const CLAIM_STAMPS = Object.freeze([
  'lastLoginDate', 'lastBattleDate', 'morningAfterDate', 'firstSeenDate',
  'dailyKey', 'sellbackDay', 'earnedOpensDay', 'packStreakDay',
  'skipDay', 'shieldBoughtDay', 'paidRerollDay',
  'dailyStatsDate', 'weeklyStatsDate', 'crawlClaimedWeek', 'catchUpWeek',
]);

export const SERVER_FIELDS = Object.freeze([
  ...ECONOMY_FIELDS,
  ...CLAIM_STAMPS,
  'seasonKey',
  'crawlGateUntil',
]);

const RATING_KEYS = ['rating', 'pvpRating', 'ladderRating', 'mmr'];
const PLAQUES = Object.freeze({ plaque_10: 10, plaque_25: 25, plaque_50: 50 });
const MONTHS = Object.freeze({
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
});
const STAMP = /^(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}) (\d{4})$/;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj || {}, key);

const whole = (value, lo, hi) => {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(hi, Math.max(lo, Math.trunc(n)));
};

export function lifetimeXp(level, xp) {
  const lv = Math.min(200, Math.max(1, whole(level, 1, 200) ?? 1));
  let life = Math.max(0, whole(xp, 0, 100000000) ?? 0);
  for (let l = 1; l < lv; l += 1) life += Math.floor(100 * (1.5 ** (l - 1)));
  return life;
}

export function levelFromLifetime(life) {
  let left = Math.max(0, Math.trunc(life));
  let level = 1;
  while (level < 200) {
    const need = Math.floor(100 * (1.5 ** (level - 1)));
    if (left < need) break;
    left -= need;
    level += 1;
  }
  return { level, xp: left };
}

export function levelBonusCoins(fromLevel, toLevel) {
  const from = Math.max(1, whole(fromLevel, 1, 200) ?? 1);
  const to = Math.max(from, whole(toLevel, 1, 200) ?? from);
  let bonus = 0;
  for (let level = from + 1; level <= to; level += 1) bonus += 100 * level;
  return bonus;
}

export function currentSeasonNumber(now = Date.now()) {
  const date = new Date(now);
  const months = (date.getUTCFullYear() - 2026) * 12 + date.getUTCMonth() - 3;
  return Math.floor(months / 3) + 1;
}

export function parseStamp(value) {
  if (typeof value !== 'string') return null;
  const iso = ISO_DAY.exec(value);
  if (iso) {
    const month = Number(iso[2]) - 1;
    const day = Number(iso[3]);
    const time = Date.UTC(Number(iso[1]), month, day);
    const back = new Date(time);
    if (back.getUTCMonth() !== month || back.getUTCDate() !== day) return null;
    return time;
  }
  const match = STAMP.exec(value);
  if (!match) return null;
  const month = MONTHS[match[1]];
  const day = Number(match[2]);
  const time = Date.UTC(Number(match[3]), month, day);
  const back = new Date(time);
  if (back.getUTCMonth() !== month || back.getUTCDate() !== day) return null;
  return time;
}

function intList(value, max = CARD_ID_MAX) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const n = whole(item, 1, max);
    if (n == null || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

function starMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [key, star] of Object.entries(value)) {
    const id = whole(key, 1, CARD_ID_MAX);
    const n = whole(star, 1, 3);
    if (id == null || n == null) continue;
    out[String(id)] = n;
  }
  return out;
}

function chargeList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((n) => whole(n, 1, 100000))
    .filter((n) => n != null)
    .slice(0, 20);
}

function stringList(value, pattern, cap) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || !pattern.test(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= cap) break;
  }
  return out;
}

function pickInt(incoming, accepted, key, lo, hi, fallback) {
  if (!has(incoming, key)) return { value: accepted[key] ?? fallback, clamped: false };
  const n = whole(incoming[key], lo, hi);
  if (n == null) return { value: accepted[key] ?? fallback, clamped: true };
  return { value: n, clamped: false };
}

function clampStamp(key, incoming, accepted, now) {
  const prev = typeof accepted[key] === 'string' ? accepted[key] : null;
  if (!has(incoming, key)) return { value: prev, clamped: false };
  const claimed = incoming[key];
  if (claimed == null || claimed === '') {
    return prev ? { value: prev, clamped: true } : { value: null, clamped: false };
  }
  const claimedAt = parseStamp(claimed);
  if (claimedAt == null) return { value: prev, clamped: true };
  const day = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const prevAt = parseStamp(prev);
  if (claimedAt > day + DATE_SKEW_DAYS * 86400000) {
    return { value: prevAt != null && prevAt <= day + DATE_SKEW_DAYS * 86400000 ? prev : null, clamped: true };
  }
  if (prevAt != null && claimedAt < prevAt) return { value: prev, clamped: true };
  return { value: claimed, clamped: false };
}

function clampGate(incoming, accepted, now) {
  const prev = typeof accepted.crawlGateUntil === 'number' ? accepted.crawlGateUntil : null;
  if (!has(incoming, 'crawlGateUntil')) return { value: prev, clamped: false };
  const claimed = incoming.crawlGateUntil;
  if (claimed == null) {
    if (prev != null && prev > now) return { value: prev, clamped: true };
    return { value: null, clamped: false };
  }
  const n = whole(claimed, 0, Number.MAX_SAFE_INTEGER);
  if (n == null) return { value: prev, clamped: true };
  const ceiling = now + 24 * 3600 * 1000 + CLOCK_SKEW_MS;
  if (n > ceiling) return { value: prev != null && prev <= ceiling ? prev : ceiling, clamped: true };
  if (prev != null && prev > now + CLOCK_SKEW_MS && n + CLOCK_SKEW_MS < prev) {
    return { value: prev, clamped: true };
  }
  return { value: n, clamped: false };
}

function clampDoubler(incoming, accepted, ledger, now) {
  const prev = typeof accepted.coinDoublerExpiresAt === 'number' ? accepted.coinDoublerExpiresAt : null;
  if (!has(incoming, 'coinDoublerExpiresAt')) return { value: prev, clamped: false };
  const claimed = incoming.coinDoublerExpiresAt;
  const span = typeof ledger.doublerEndsAt === 'number' ? ledger.doublerEndsAt : 0;
  const cap = Math.max(prev || 0, span);
  if (claimed == null) return { value: null, clamped: false };
  const n = whole(claimed, 0, Number.MAX_SAFE_INTEGER);
  if (n == null) return { value: prev, clamped: true };
  if (cap <= 0) {
    if (n > now + CLOCK_SKEW_MS) return { value: null, clamped: true };
    return { value: n, clamped: false };
  }
  if (n > cap + CLOCK_SKEW_MS) return { value: cap, clamped: true };
  return { value: n, clamped: false };
}

function clampSeason(incoming, accepted, now) {
  const prev = typeof accepted.seasonKey === 'string' ? accepted.seasonKey : null;
  const prevN = Number(/^season-(\d+)$/.exec(prev ?? '')?.[1]) || null;
  if (!has(incoming, 'seasonKey')) return { value: prev, clamped: false };
  const claimed = incoming.seasonKey;
  if (claimed == null || claimed === '') {
    return prev ? { value: prev, clamped: true } : { value: null, clamped: false };
  }
  const nextN = Number(/^season-(\d+)$/.exec(claimed)?.[1]);
  if (!nextN || nextN < 1) return { value: prev, clamped: true };
  const current = currentSeasonNumber(now);
  const floor = prevN || 1;
  const ceil = Math.max(floor, current);
  if (nextN < floor || nextN > ceil) return { value: prev ?? `season-${ceil}`, clamped: true };
  return { value: `season-${nextN}`, clamped: false };
}

function coinPendingOf(accepted, ledger) {
  const player = Math.max(0, whole(ledger.playerCoins, 0, 2_000_000_000) ?? 0);
  const party = Math.max(0, whole(ledger.partyCoins, 0, 2_000_000_000) ?? 0);
  const pack = Math.max(0, whole(ledger.packCoins, 0, 2_000_000_000) ?? 0);
  return Math.max(0, player - (accepted.playersCoinsMark || 0))
    + Math.max(0, party - (accepted.partyMark || 0))
    + Math.max(0, pack - (accepted.packCoinsMark || 0))
    + Math.max(0, accepted.bonusBank || 0);
}

function gemPendingOf(accepted, ledger) {
  const purchased = Math.max(0, whole(ledger.purchasedGems, 0, 2_000_000_000) ?? 0);
  const mark = accepted.purchasedGemsMark || 0;
  return (accepted.gemBank || 0) + Math.max(0, purchased - mark);
}

/**
 * What a reader should see: accepted balances plus grants the server has
 * recorded and this save has not taken yet. Does not spend those grants.
 */
export function projectEconomy(accepted, ledger = {}, now = Date.now()) {
  const coins = (accepted.coins || 0) + coinPendingOf(accepted, ledger);
  const purchased = Math.max(0, whole(ledger.purchasedGems, 0, 2_000_000_000) ?? 0);
  const reversal = Math.max(0, (accepted.purchasedGemsMark || 0) - purchased);
  const gems = Math.max(0, (accepted.gems || 0) + gemPendingOf(accepted, ledger) - reversal);
  const packs = (accepted.cardPacks || 0) + (accepted.packBank || 0);
  return {
    coins,
    gems,
    cardPacks: packs,
    bonusDeckSlot: accepted.bonusDeckSlot === true || purchased > 0,
    decksUnlocked: accepted.decksUnlocked === true || ledger.deckSlots === true,
    storageUnlocked: accepted.storageUnlocked === true || ledger.storage === true,
    instantOpen: accepted.instantOpen === true || ledger.instantOpen === true,
    now,
  };
}

function foldCoins(accepted, ledger, taken) {
  const next = {
    playersCoinsMark: accepted.playersCoinsMark || 0,
    partyMark: accepted.partyMark || 0,
    packCoinsMark: accepted.packCoinsMark || 0,
    bonusBank: accepted.bonusBank || 0,
  };
  let left = Math.max(0, taken);
  const bonus = next.bonusBank;
  const useBonus = Math.min(left, bonus);
  next.bonusBank = bonus - useBonus;
  left -= useBonus;
  const playerRoom = Math.max(0, (whole(ledger.playerCoins, 0, 2_000_000_000) ?? 0) - next.playersCoinsMark);
  const usePlayer = Math.min(left, playerRoom);
  next.playersCoinsMark += usePlayer;
  left -= usePlayer;
  const partyRoom = Math.max(0, (whole(ledger.partyCoins, 0, 2_000_000_000) ?? 0) - next.partyMark);
  const useParty = Math.min(left, partyRoom);
  next.partyMark += useParty;
  left -= useParty;
  const packRoom = Math.max(0, (whole(ledger.packCoins, 0, 2_000_000_000) ?? 0) - next.packCoinsMark);
  next.packCoinsMark += Math.min(left, packRoom);
  return next;
}

/**
 * Compare one uploaded save with the last accepted economy and the ledgers.
 * Increases the ledgers cannot explain are clamped. Decreases (spends) stick,
 * and a later upload cannot put them back. A missing field keeps the accepted
 * value, which is how a partial save from an old client fails safe.
 */
export function reconcileEconomy({
  accepted,
  incoming,
  ledger = {},
  now = Date.now(),
  suppliedMac = null,
  storedMac = null,
  suppliedEconomyRev = null,
}) {
  const reasons = new Set();
  const note = (reason, clamped) => {
    if (clamped) reasons.add(reason);
  };

  if (suppliedMac != null && suppliedMac !== '' && suppliedMac !== storedMac) reasons.add('integrity');
  if (suppliedEconomyRev != null && (!Number.isInteger(suppliedEconomyRev) || suppliedEconomyRev < (accepted.economyRev || 1))) {
    reasons.add('replay');
  }

  const baseCoins = accepted.coins || 0;
  const baseGems = accepted.gems || 0;
  const purchased = Math.max(0, whole(ledger.purchasedGems, 0, 2_000_000_000) ?? 0);
  const reversal = Math.max(0, (accepted.purchasedGemsMark || 0) - purchased);

  let bonusBank = accepted.bonusBank || 0;
  const battles = Math.max(0, whole(ledger.battles, 0, 10000000) ?? 0);
  const xpRoom = Math.max(0, battles - (accepted.battlesMark || 0)) * BATTLE_XP_ROOM;
  const baseLife = lifetimeXp(accepted.level || 1, accepted.xp || 0);
  const claimedLevel = pickInt(incoming, accepted, 'level', 1, 200, 1);
  const claimedXp = pickInt(incoming, accepted, 'xp', 0, 100000000, 0);
  note('economy', claimedLevel.clamped || claimedXp.clamped);
  let life = lifetimeXp(claimedLevel.value, claimedXp.value);
  if (life > baseLife + xpRoom) {
    life = baseLife + xpRoom;
    reasons.add('economy');
  }
  const progressed = levelFromLifetime(life);
  const levelBonus = levelBonusCoins(accepted.level || 1, progressed.level);
  bonusBank += levelBonus;

  const gemBank = (accepted.gemBank || 0) + Math.max(0, purchased - (accepted.purchasedGemsMark || 0));
  const gemAvailable = Math.max(0, baseGems + gemBank - reversal);
  const claimedGems = pickInt(incoming, { gems: baseGems }, 'gems', 0, 2_000_000_000, 0);
  note('economy', claimedGems.clamped);
  let gems = claimedGems.value;
  if (gems > gemAvailable) {
    gems = gemAvailable;
    reasons.add('economy');
  }
  const gemSpend = Math.max(0, gemAvailable - gems);

  const claimedDebt = pickInt(incoming, accepted, 'gemDebt', 0, 10000000, 0);
  let gemDebt = claimedDebt.value;
  if (gemDebt < (accepted.gemDebt || 0)) {
    gemDebt = accepted.gemDebt || 0;
    reasons.add('economy');
  }

  const claimedMark = pickInt(incoming, accepted, 'lastSyncedServerGems', 0, 2_000_000_000, 0);
  let lastSyncedServerGems = claimedMark.value;
  const markFloor = accepted.lastSyncedServerGems || 0;
  const markCeil = Math.max(markFloor, purchased);
  if (lastSyncedServerGems < markFloor || lastSyncedServerGems > markCeil) {
    lastSyncedServerGems = Math.min(markCeil, Math.max(markFloor, lastSyncedServerGems));
    reasons.add('economy');
  }

  let gemLeft = gemSpend;
  const hadPremium = accepted.hasBattlePassPremium === true;
  let hasBattlePassPremium = hadPremium;
  if (has(incoming, 'hasBattlePassPremium') && incoming.hasBattlePassPremium === true && !hadPremium) {
    if (gemLeft >= PREMIUM_PASS_GEMS) {
      hasBattlePassPremium = true;
      gemLeft -= PREMIUM_PASS_GEMS;
    } else {
      reasons.add('economy');
    }
  } else if (has(incoming, 'hasBattlePassPremium') && incoming.hasBattlePassPremium !== true) {
    hasBattlePassPremium = false;
  }

  const packBank = accepted.packBank || 0;
  const claimedPacks = pickInt(incoming, accepted, 'cardPacks', 0, 100000, 0);
  const claimedPremium = pickInt(incoming, accepted, 'premiumPacks', 0, 100000, 0);
  const claimedLegendary = pickInt(incoming, accepted, 'legendaryPacks', 0, 100000, 0);
  note('economy', claimedPacks.clamped || claimedPremium.clamped || claimedLegendary.clamped);

  let legendaryPacks = claimedLegendary.value;
  const legendaryBank = accepted.legendaryBank || 0;
  const legendaryRoom = Math.floor(gemLeft / LEGENDARY_PACK_GEMS) + legendaryBank;
  const legendaryAdd = Math.max(0, legendaryPacks - (accepted.legendaryPacks || 0));
  if (legendaryAdd > legendaryRoom) {
    legendaryPacks = (accepted.legendaryPacks || 0) + legendaryRoom;
    reasons.add('economy');
  }
  const legendaryTaken = Math.max(0, legendaryPacks - (accepted.legendaryPacks || 0));
  const legendaryFromBank = Math.min(legendaryTaken, legendaryBank);
  gemLeft -= (legendaryTaken - legendaryFromBank) * LEGENDARY_PACK_GEMS;

  let premiumPacks = claimedPremium.value;
  const premiumBank = accepted.premiumBank || 0;
  const premiumRoom = Math.floor(gemLeft / PREMIUM_PACK_GEMS) + premiumBank;
  const premiumAdd = Math.max(0, premiumPacks - (accepted.premiumPacks || 0));
  if (premiumAdd > premiumRoom) {
    premiumPacks = (accepted.premiumPacks || 0) + premiumRoom;
    reasons.add('economy');
  }
  const premiumTaken = Math.max(0, premiumPacks - (accepted.premiumPacks || 0));
  const premiumFromBank = Math.min(premiumTaken, premiumBank);
  gemLeft -= (premiumTaken - premiumFromBank) * PREMIUM_PACK_GEMS;

  const coinFromGems = gemLeft * COINS_PER_GEM;
  const pending = coinPendingOf({ ...accepted, bonusBank }, ledger);
  const coinCeiling = baseCoins + pending + coinFromGems;
  const claimedCoins = pickInt(incoming, { coins: baseCoins }, 'coins', 0, 2_000_000_000, 0);
  note('economy', claimedCoins.clamped);
  let coins = claimedCoins.value;
  if (coins > coinCeiling) {
    coins = coinCeiling;
    reasons.add('economy');
  }
  const taken = Math.max(0, coins - baseCoins);
  const folded = foldCoins({ ...accepted, bonusBank }, ledger, taken);
  const coinSpend = Math.max(0, coinCeiling - coins);

  let cardPacks = claimedPacks.value;
  const packRoom = packBank + Math.floor(coinSpend / COIN_PACK_PRICE);
  const packAdd = Math.max(0, cardPacks - (accepted.cardPacks || 0));
  if (packAdd > packRoom) {
    cardPacks = (accepted.cardPacks || 0) + packRoom;
    reasons.add('economy');
  }
  const packsTaken = Math.max(0, cardPacks - (accepted.cardPacks || 0));
  const packBankLeft = Math.max(0, packBank - packsTaken);

  const ownedPrev = intList(accepted.ownedCards);
  const ownedSet = new Set(ownedPrev);
  const packIds = new Set(intList(ledger.packCardIds));
  let slots = accepted.cardSlots || 0;
  const claimedCards = has(incoming, 'ownedCards') ? intList(incoming.ownedCards) : ownedPrev;
  const ownedCards = [];
  let droppedCard = false;
  for (const id of claimedCards) {
    if (ownedSet.has(id) || packIds.has(id)) {
      ownedCards.push(id);
      continue;
    }
    if (slots > 0) {
      slots -= 1;
      ownedCards.push(id);
      continue;
    }
    droppedCard = true;
  }
  if (droppedCard) reasons.add('economy');
  const ownedNow = new Set(ownedCards);

  const starsPrev = starMap(accepted.cardStars);
  const starsClaimed = has(incoming, 'cardStars') ? starMap(incoming.cardStars) : starsPrev;
  const receiptRows = Math.max(0, (whole(ledger.packRows, 0, 1000000) ?? 0) - (accepted.packRowsMark || 0));
  let starBudget = receiptRows * 5 + (accepted.cardSlots || 0);
  const cardStars = {};
  for (const id of ownedCards) {
    const key = String(id);
    const prevStar = starsPrev[key] || 0;
    const claimedStar = starsClaimed[key] || prevStar || (ownedNow.has(id) ? 0 : 0);
    const want = starsClaimed[key] == null ? prevStar : claimedStar;
    let next = Math.min(3, Math.max(prevStar, want || 0));
    if (!starsClaimed[key] && prevStar) next = prevStar;
    const need = !ownedSet.has(id) ? Math.max(0, next - 1) : Math.max(0, next - prevStar);
    if (need > starBudget) {
      next = (!ownedSet.has(id) ? 1 : prevStar) + starBudget;
      next = Math.min(3, next);
      reasons.add('economy');
    }
    starBudget -= !ownedSet.has(id) ? Math.max(0, next - 1) : Math.max(0, next - prevStar);
    if (next > 0) cardStars[key] = next;
  }

  const cosmeticsPrev = stringList(accepted.unlockedCosmetics, /^[a-z0-9-]{1,40}$/, 24);
  let unlockedCosmetics = cosmeticsPrev;
  if (has(incoming, 'unlockedCosmetics')) {
    const claimedCosmetics = stringList(incoming.unlockedCosmetics, /^[a-z0-9-]{1,40}$/, 24);
    if (hasBattlePassPremium) {
      unlockedCosmetics = claimedCosmetics;
    } else if (claimedCosmetics.some((id) => !cosmeticsPrev.includes(id))) {
      unlockedCosmetics = cosmeticsPrev;
      reasons.add('economy');
    } else {
      unlockedCosmetics = claimedCosmetics.filter((id) => cosmeticsPrev.includes(id));
    }
  }

  const plaquesPrev = stringList(accepted.claimedPlaques, /^plaque_(10|25|50)$/, 3);
  let claimedPlaques = plaquesPrev;
  if (has(incoming, 'claimedPlaques')) {
    const claimed = stringList(incoming.claimedPlaques, /^plaque_(10|25|50)$/, 3);
    claimedPlaques = claimed.filter((id) => plaquesPrev.includes(id) || progressed.level >= PLAQUES[id]);
    if (claimedPlaques.length !== claimed.length) reasons.add('economy');
  }

  const boolField = (key, serverOn) => {
    const prev = accepted[key] === true || serverOn === true;
    if (!has(incoming, key)) return { value: prev, clamped: false };
    if (incoming[key] === true && !prev) return { value: false, clamped: true };
    return { value: incoming[key] === true, clamped: false };
  };
  const decks = boolField('decksUnlocked', ledger.deckSlots);
  const storage = boolField('storageUnlocked', ledger.storage);
  const instant = boolField('instantOpen', ledger.instantOpen);
  note('economy', decks.clamped || storage.clamped || instant.clamped);
  const bonusDeck = (accepted.bonusDeckSlot === true || purchased > 0)
    ? true
    : (incoming.bonusDeckSlot === true ? false : accepted.bonusDeckSlot === true);
  if (incoming.bonusDeckSlot === true && !accepted.bonusDeckSlot && purchased <= 0) reasons.add('economy');

  const seasonXpClaim = pickInt(incoming, accepted, 'seasonXP', 0, 100000000, 0);
  let seasonXP = seasonXpClaim.value;
  const xpGain = Math.max(0, life - baseLife);
  if (seasonXP > (accepted.seasonXP || 0) + xpGain) {
    seasonXP = (accepted.seasonXP || 0) + xpGain;
    reasons.add('economy');
  }

  const stamps = {};
  for (const key of CLAIM_STAMPS) {
    const stamp = clampStamp(key, incoming, accepted, now);
    stamps[key] = stamp.value;
    note('timestamp', stamp.clamped);
  }
  const season = clampSeason(incoming, accepted, now);
  note('timestamp', season.clamped);
  const gate = clampGate(incoming, accepted, now);
  note('timestamp', gate.clamped);
  const doubler = clampDoubler(incoming, accepted, ledger, now);
  note('timestamp', doubler.clamped);

  const prevCharges = chargeList(accepted.pendingGemCharges);
  const claimedCharges = has(incoming, 'pendingGemCharges') ? chargeList(incoming.pendingGemCharges) : prevCharges;
  const prevSum = prevCharges.reduce((sum, n) => sum + n, 0);
  const nextSum = claimedCharges.reduce((sum, n) => sum + n, 0);
  let pendingGemCharges = claimedCharges;
  if (nextSum > prevSum + gemSpend) {
    pendingGemCharges = prevCharges;
    reasons.add('economy');
  }

  const economyChanged = coins !== baseCoins
    || gems !== baseGems
    || progressed.level !== (accepted.level || 1)
    || progressed.xp !== (accepted.xp || 0)
    || ownedCards.length !== ownedPrev.length;

  const next = {
    ...accepted,
    coins,
    gems,
    gemDebt,
    lastSyncedServerGems,
    pendingGemCharges,
    xp: progressed.xp,
    level: progressed.level,
    seasonXP,
    ownedCards,
    cardStars,
    cardPacks,
    premiumPacks,
    legendaryPacks,
    decksUnlocked: decks.value,
    storageUnlocked: storage.value,
    bonusDeckSlot: bonusDeck,
    instantOpen: instant.value,
    hasBattlePassPremium,
    unlockedCosmetics,
    claimedPlaques,
    coinDoublerExpiresAt: doubler.value,
    crawlGateUntil: gate.value,
    seasonKey: season.value,
    ...stamps,
    playersCoinsMark: folded.playersCoinsMark,
    partyMark: folded.partyMark,
    packCoinsMark: folded.packCoinsMark,
    bonusBank: folded.bonusBank,
    purchasedGemsMark: purchased,
    gemBank: Math.max(0, gemBank - Math.max(0, gems - baseGems)),
    cardSlots: slots,
    packBank: packBankLeft,
    premiumBank: Math.max(0, premiumBank - premiumFromBank),
    legendaryBank: Math.max(0, legendaryBank - legendaryFromBank),
    battlesMark: (accepted.battlesMark || 0) + Math.min(
      Math.max(0, battles - (accepted.battlesMark || 0)),
      Math.ceil(xpGain / BATTLE_XP_ROOM),
    ),
    packRowsMark: whole(ledger.packRows, 0, 1000000) ?? (accepted.packRowsMark || 0),
    economyRev: (accepted.economyRev || 1) + (economyChanged || reasons.size ? 1 : 0),
  };

  const clamped = reasons.size > 0;
  return {
    accepted: next,
    clamped,
    reasons: [...reasons],
    notice: clamped ? TILL_NOTICE : null,
  };
}

/** The first server-held save. Amounts are kept. Future stamps are not. */
export function anchorEconomy(save, ledger = {}, now = Date.now()) {
  const seeded = {
    coins: 0,
    gems: 0,
    gemDebt: 0,
    lastSyncedServerGems: 0,
    pendingGemCharges: [],
    xp: 0,
    level: 1,
    seasonXP: 0,
    ownedCards: [],
    cardStars: {},
    cardPacks: 0,
    premiumPacks: 0,
    legendaryPacks: 0,
    decksUnlocked: false,
    storageUnlocked: false,
    bonusDeckSlot: false,
    instantOpen: false,
    hasBattlePassPremium: false,
    unlockedCosmetics: [],
    claimedPlaques: [],
    coinDoublerExpiresAt: null,
    crawlGateUntil: null,
    seasonKey: null,
    playersCoinsMark: whole(ledger.playerCoins, 0, 2_000_000_000) ?? 0,
    purchasedGemsMark: whole(ledger.purchasedGems, 0, 2_000_000_000) ?? 0,
    partyMark: whole(ledger.partyCoins, 0, 2_000_000_000) ?? 0,
    packCoinsMark: whole(ledger.packCoins, 0, 2_000_000_000) ?? 0,
    battlesMark: whole(ledger.battles, 0, 10000000) ?? 0,
    packRowsMark: whole(ledger.packRows, 0, 1000000) ?? 0,
    gemBank: 0,
    cardSlots: 0,
    packBank: 0,
    bonusBank: 0,
    economyRev: 1,
  };
  for (const key of CLAIM_STAMPS) seeded[key] = null;
  const result = reconcileEconomy({
    accepted: seeded,
    incoming: save || {},
    // No ledger room on the way in: the save's own amounts are the baseline,
    // except timestamps, which still cannot sit in the future.
    ledger: {
      ...ledger,
      playerCoins: seeded.playersCoinsMark,
      purchasedGems: seeded.purchasedGemsMark,
      partyCoins: seeded.partyMark,
      packCoins: seeded.packCoinsMark,
      battles: seeded.battlesMark,
      packRows: seeded.packRowsMark,
      packCardIds: [],
    },
    now,
  });
  // Grandfather the amounts the first save actually holds. The reconcile
  // above only let them rise by zero, which would wipe a real player's first
  // upload. Stamps stay clamped: a future claim date is not a balance.
  const kept = { ...result.accepted };
  const copyInt = (key, lo, hi, fallback) => {
    const n = whole(save?.[key], lo, hi);
    kept[key] = n == null ? fallback : n;
  };
  copyInt('coins', 0, 2_000_000_000, 0);
  copyInt('gems', 0, 2_000_000_000, 0);
  copyInt('gemDebt', 0, 10000000, 0);
  copyInt('xp', 0, 100000000, 0);
  copyInt('level', 1, 200, 1);
  copyInt('seasonXP', 0, 100000000, 0);
  copyInt('cardPacks', 0, 100000, 0);
  copyInt('premiumPacks', 0, 100000, 0);
  copyInt('legendaryPacks', 0, 100000, 0);
  copyInt('lastSyncedServerGems', 0, 2_000_000_000, 0);
  if (Array.isArray(save?.ownedCards)) kept.ownedCards = intList(save.ownedCards);
  kept.cardStars = starMap(save?.cardStars);
  kept.pendingGemCharges = chargeList(save?.pendingGemCharges);
  kept.unlockedCosmetics = stringList(save?.unlockedCosmetics, /^[a-z0-9-]{1,40}$/, 24);
  kept.claimedPlaques = stringList(save?.claimedPlaques, /^plaque_(10|25|50)$/, 3);
  kept.hasBattlePassPremium = save?.hasBattlePassPremium === true;
  kept.decksUnlocked = save?.decksUnlocked === true;
  kept.storageUnlocked = save?.storageUnlocked === true;
  kept.bonusDeckSlot = save?.bonusDeckSlot === true;
  kept.instantOpen = save?.instantOpen === true;
  kept.economyRev = 1;
  const stamped = result.reasons.includes('timestamp') || result.reasons.includes('integrity');
  return {
    accepted: kept,
    clamped: stamped,
    reasons: result.reasons.filter((reason) => reason === 'timestamp' || reason === 'integrity'),
    notice: stamped ? TILL_NOTICE : null,
  };
}

/** Drop client-supplied authority that is not a save field the server keeps. */
export function stripClientAuthority(save) {
  const next = { ...(save || {}) };
  for (const key of RATING_KEYS) delete next[key];
  delete next.economyMac;
  return next;
}

/** Lay the server's corrected fields over the payload this device sent. */
export function overlayServerSave(payload, serverSave) {
  const next = { ...(payload || {}) };
  if (!serverSave || typeof serverSave !== 'object') return next;
  for (const key of SERVER_FIELDS) {
    if (has(serverSave, key)) next[key] = serverSave[key];
  }
  return next;
}

// The most a save can honestly gain between two uploads. An upload goes three
// seconds after a change, but a device can have played offline for weeks, or
// cashed in a whole season's tiles in one sitting, so these are set well above
// every reward in the game put together (saveEconomy.test.js adds them up).
// They are here to catch a balance typed into localStorage, nothing finer.
export const TILL_REACH = Object.freeze({
  coins: 100_000,
  gems: 1_500,
  xp: 25_000,
  seasonXP: 25_000,
  // What the coins and the gems above can buy.
  cardPacks: 500,
  premiumPacks: 500,
  legendaryPacks: 500,
  doublerMs: 60 * 24 * 3600 * 1000,
});

export const AMOUNTS = ['coins', 'gems', 'seasonXP', 'cardPacks', 'premiumPacks', 'legendaryPacks'];
/**
 * What the server's answer can add to a save: the shortcuts it has sold this
 * account, and the deck slot a first purchase brings. A device that took the
 * account's save before its own had gone up has paid for one and lost it, and
 * this is how it comes back.
 */
export const SOLD_FLAGS = Object.freeze(['decksUnlocked', 'storageUnlocked', 'instantOpen', 'bonusDeckSlot']);
// What a reset keeps of the things a shortfall can hold (keptThroughReset in
// gameStore.js, the one list; saveEconomy.test.js derives its expectation from
// it, so the two cannot drift): the gems, the packs bought with gems, the
// running Coin Doubler, the cosmetics, this season's Premium Pass and the
// Shortcuts bought with gems.
export const KEPT_THROUGH_RESET = [
  'gems', 'premiumPacks', 'legendaryPacks', 'coinDoublerExpiresAt', 'unlockedCosmetics', 'hasBattlePassPremium',
  ...SOLD_FLAGS,
];
const amount = (save, key) => Math.max(0, whole(save?.[key], 0, 2_000_000_000) ?? 0);
const life = (save) => (save ? lifetimeXp(save.level, save.xp) : 0);
const doublerEnd = (save) => whole(save?.coinDoublerExpiresAt ?? 0, 0, Number.MAX_SAFE_INTEGER) ?? 0;

/**
 * What this device keeps once the server has answered an upload.
 *
 * The server's ledgers know battles, purchases, daily grants and pack
 * receipts. They have never heard of a Battle Pass tile, a challenge, a level
 * or plaque reward, an achievement, a card's stars or anything bought with
 * earned gems, so the save it answers with is missing all of those, and laying
 * that over the store took them back three seconds after the player got them.
 *
 * So the device keeps its own amounts, and gives up only a gain that no play
 * could make since `before`, the save the two last agreed on (null when that
 * is not known: the server's own amounts then stand in for it). Measured from
 * there and not from the server's amounts, because what the ledgers miss adds
 * up from one upload to the next.
 *
 * Everything else is the device's own:
 *  - The gem books (lastSyncedServerGems, pendingGemCharges, gemDebt). They
 *    say which purchases these gems already count, and with the server's
 *    older mark the next reconcile credits a purchase twice, or takes it for
 *    a chargeback.
 *  - The claim dates. The server refuses one it thinks is in the wrong day (a
 *    flight west, a clock set wrong) and answers with an older or a later
 *    one. Put back on the store, that opened the same day's rewards again
 *    after every save.
 *  - The season, which the device rolls by its own clock, and the walk's wait,
 *    which a paid skip clears.
 */
export function settleTill(payload, serverSave, before = null, now = Date.now()) {
  const next = { ...(payload || {}) };
  if (!serverSave || typeof serverSave !== 'object') return next;
  for (const key of SOLD_FLAGS) if (serverSave[key] === true) next[key] = true;

  const base = (key) => Math.max(amount(before, key), amount(serverSave, key));
  // Bought gems are no gain to be doubted, however many. The mark moves only
  // when the device has read the server's own balance.
  const bought = before
    ? Math.max(0, amount(payload, 'lastSyncedServerGems') - amount(before, 'lastSyncedServerGems'))
    : 0;
  for (const key of AMOUNTS) {
    if (!has(serverSave, key)) continue;
    const reach = TILL_REACH[key] + (key === 'gems' ? bought : 0);
    if (amount(payload, key) > base(key) + reach) next[key] = base(key);
  }

  if (has(serverSave, 'level') && has(serverSave, 'xp')) {
    const from = life(before) > life(serverSave) ? before : serverSave;
    if (life(payload) > life(from) + TILL_REACH.xp) {
      next.level = from.level;
      next.xp = from.xp;
    }
  }

  if (has(serverSave, 'coinDoublerExpiresAt')) {
    const ends = Math.max(now, doublerEnd(before), doublerEnd(serverSave));
    if (doublerEnd(payload) > ends + TILL_REACH.doublerMs) next.coinDoublerExpiresAt = serverSave.coinDoublerExpiresAt;
  }
  return next;
}

// What the server writes over an upload with its own copy.
export const ACCOUNT_FIELDS = Object.freeze([...SERVER_FIELDS, 'claimedPlaques']);

const FLAGS = [...SOLD_FLAGS, 'hasBattlePassPremium'];
const LISTS = ['ownedCards', 'unlockedCosmetics', 'claimedPlaques'];
const list = (save, key) => (Array.isArray(save?.[key]) ? save[key] : []);
/** What a save has or has not: given a second time, it changes nothing. */
export const HELD_ONCE = Object.freeze([...LISTS, ...FLAGS, 'cardStars', 'coinDoublerExpiresAt']);
const missing = (from, than) => {
  const held = new Set(than.map(String));
  return from.filter((item) => !held.has(String(item)));
};

/**
 * What `mine` holds that `account`, the server's copy of it, does not: the
 * rewards settleTill kept on this device. Null when it lacks nothing.
 *
 * This device has the only record of these, so when another device's play
 * comes back from the account they are added on top of it (addShortfall).
 */
export function shortfall(mine, account) {
  const amounts = {};
  for (const key of AMOUNTS) {
    const more = amount(mine, key) - amount(account, key);
    if (more > 0) amounts[key] = more;
  }
  const xp = Math.max(0, life(mine) - life(account));
  const lists = {};
  for (const key of LISTS) {
    const more = missing(list(mine, key), list(account, key));
    if (more.length > 0) lists[key] = more;
  }
  const flags = FLAGS.filter((key) => mine?.[key] === true && account?.[key] !== true);
  const known = starMap(account?.cardStars);
  const stars = Object.fromEntries(
    Object.entries(starMap(mine?.cardStars)).filter(([id, n]) => n > (known[id] ?? 0)),
  );
  const doubler = doublerEnd(mine) > doublerEnd(account) ? doublerEnd(mine) : 0;
  const nothing = xp === 0 && doubler === 0 && flags.length === 0
    && [amounts, lists, stars].every((part) => Object.keys(part).length === 0);
  return nothing ? null : { amounts, xp, lists, flags, stars, doubler, seasonKey: mine?.seasonKey ?? null };
}

/**
 * A shortfall, or as much of it as `held`, a later one against the same copy,
 * still has: what the player spent in between is not owed to them again.
 */
export function stillOwed(owed, held) {
  if (!owed || !held) return null;
  const least = (a, b) => Object.fromEntries(
    Object.keys(a).filter((key) => key in b).map((key) => [key, Math.min(a[key], b[key])]),
  );
  return {
    amounts: least(owed.amounts, held.amounts),
    xp: Math.min(owed.xp, held.xp),
    lists: Object.fromEntries(Object.entries(owed.lists).map(([key, ids]) => {
      const now = new Set((held.lists[key] ?? []).map(String));
      return [key, ids.filter((id) => now.has(String(id)))];
    })),
    flags: owed.flags.filter((key) => held.flags.includes(key)),
    stars: least(owed.stars, held.stars),
    doubler: Math.min(owed.doubler, held.doubler),
    seasonKey: owed.seasonKey,
  };
}

/**
 * `save`, with a shortfall put back on top. Season XP and the Premium Pass go
 * only onto the season they were earned in. `afterReset`: the save has been
 * reset since, so only what a reset keeps comes back (keptThroughReset in
 * gameStore.js): the rest is what the player asked to be rid of.
 */
export function addShortfall(save, owed, { afterReset = false } = {}) {
  const next = { ...(save || {}) };
  if (!owed) return next;
  const sameSeason = (next.seasonKey ?? null) === owed.seasonKey;
  const kept = (key) => (
    (sameSeason || (key !== 'seasonXP' && key !== 'hasBattlePassPremium'))
    && (!afterReset || KEPT_THROUGH_RESET.includes(key))
  );
  for (const [key, more] of Object.entries(owed.amounts)) {
    if (kept(key)) next[key] = amount(next, key) + more;
  }
  if (owed.xp > 0 && kept('xp')) Object.assign(next, levelFromLifetime(life(next) + owed.xp));
  for (const [key, more] of Object.entries(owed.lists)) {
    if (kept(key)) next[key] = [...list(next, key), ...missing(more, list(next, key))];
  }
  for (const key of owed.flags) if (kept(key)) next[key] = true;
  if (kept('cardStars') && Object.keys(owed.stars).length > 0) {
    const stars = { ...(next.cardStars || {}) };
    for (const [id, n] of Object.entries(owed.stars)) stars[id] = Math.max(n, stars[id] ?? 0);
    next.cardStars = stars;
  }
  if (owed.doubler > doublerEnd(next)) next.coinDoublerExpiresAt = owed.doubler;
  return next;
}
