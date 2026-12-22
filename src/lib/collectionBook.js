// The collection book: five sets, one per rarity, each with a completion
// reward claimed once. The catalog is passed in so this stays free of the
// store (the store is what pays).

// Names and blurbs are the House, winking. The reward figures stay plain.
export const COLLECTION_SETS = Object.freeze([
  { id: 'common', name: 'The Easy Yes', blurb: 'They said yes before the drinks landed.', reward: Object.freeze({ coins: 250, packs: 0 }) },
  { id: 'uncommon', name: 'Second Dates', blurb: 'Back again, and this time they packed a toothbrush.', reward: Object.freeze({ coins: 400, packs: 1 }) },
  { id: 'rare', name: 'The Back Room', blurb: 'Knock twice. Somebody needs to find a robe first.', reward: Object.freeze({ coins: 700, packs: 1 }) },
  { id: 'epic', name: 'Private Booking', blurb: 'Reservation only. The curtains do the rest.', reward: Object.freeze({ coins: 1000, packs: 2 }) },
  { id: 'legendary', name: 'The Owner’s Key', blurb: 'A key to the good room. The ceiling is a mirror.', reward: Object.freeze({ coins: 2000, packs: 3 }) },
].map((row) => Object.freeze(row)));

const SET_IDS = new Set(COLLECTION_SETS.map((set) => set.id));

/** A saved claim list with anything that is not a real set dropped. */
export const normalizeClaimedSets = (raw) => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const id of raw) {
    if (typeof id === 'string' && SET_IDS.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
};

/**
 * One row per set: how many of its cards are owned, which are missing, and
 * whether the reward is waiting. `cards` is the live catalog.
 */
export const bookOf = (cards, ownedIds) => {
  const owned = new Set(ownedIds || []);
  return COLLECTION_SETS.map((set) => {
    const members = (cards || []).filter((card) => card.rarity === set.id);
    const missing = members.filter((card) => !owned.has(card.id));
    return {
      id: set.id,
      name: set.name,
      blurb: set.blurb,
      reward: set.reward,
      total: members.length,
      owned: members.length - missing.length,
      missing,
      complete: members.length > 0 && missing.length === 0,
    };
  });
};

/**
 * What the album is asking for. A finished set that has not been claimed
 * wins: the coins are already earned and easy to miss. Otherwise the first
 * set that is one card short, in the book's order (commons before the key).
 * Null when nothing is close. `rows` is bookOf's.
 */
export const albumAttention = (rows, claimedIds = []) => {
  const claimed = new Set(claimedIds || []);
  const ready = (rows || []).filter((row) => row.complete && !claimed.has(row.id));
  if (ready.length) {
    return {
      kind: 'ready',
      count: ready.length,
      badge: `${ready.length} ready`,
      accent: true,
      names: ready.map((row) => row.name),
    };
  }
  const one = (rows || []).find((row) => row.total > 0 && row.missing.length === 1);
  if (!one) return null;
  return {
    kind: 'one',
    count: 1,
    badge: '1 away',
    accent: false,
    setId: one.id,
    name: one.name,
    card: one.missing[0].name,
  };
};

/** The sentence the book puts above the sets. Empty when nothing is close. */
export const albumLead = (attention) => {
  if (!attention) return '';
  if (attention.kind === 'ready') {
    return attention.count === 1
      ? `${attention.names[0]} is full. The house owes you a round.`
      : `${attention.count} sets are full. The house owes you a round.`;
  }
  return `One card from ${attention.name}: ${attention.card}.`;
};
