// Weekly House Specials. Three jobs the house posts for everyone, counted
// from fights this server already replayed and paid. The client never sends
// a progress figure or a coin amount: house_specials_board reads the tickets,
// and claim_house_special pays the row the week named.
//
// Pure. The SQL in 20270101010000_house_specials_and_throw_downs.sql is the
// authority; houseSpecialSql.test.js holds the two copies together.

export const SPECIAL_PICK = 3;
export const SPECIAL_COIN_CAP = 200;

// `stat` is what the ticket ledger can see. Practice tickets never count.
export const SPECIAL_POOL = Object.freeze([
  {
    id: 'sits-3',
    name: 'Three Stools Deep',
    description: 'Finish 3 fights the house dealt this week.',
    stat: 'sits',
    target: 3,
    coins: 80,
  },
  {
    id: 'wins-2',
    name: 'Chuck Buys the Next Round',
    description: 'Win 2 house fights the house replayed.',
    stat: 'houseWins',
    target: 2,
    coins: 120,
  },
  {
    id: 'nightly-1',
    name: 'Keep the Nightly',
    description: 'Win tonight’s Nightly, any night this week.',
    stat: 'nightlyWins',
    target: 1,
    coins: 100,
  },
  {
    id: 'ladder-1',
    name: 'Borrow a Stranger’s Deck',
    description: 'Win 1 ladder ghost the house replayed.',
    stat: 'ladderWins',
    target: 1,
    coins: 90,
  },
  {
    id: 'sits-5',
    name: 'Still Here at Closing',
    description: 'Finish 5 fights the house dealt this week.',
    stat: 'sits',
    target: 5,
    coins: 140,
  },
  {
    id: 'wins-3',
    name: 'Three for the Felt',
    description: 'Win 3 verified fights of any kind this week.',
    stat: 'wins',
    target: 3,
    coins: 160,
  },
].map((row) => Object.freeze(row)));

const STATS = new Set(SPECIAL_POOL.map((row) => row.stat));

/** ISO week in UTC, matching Postgres `IYYY-IW`. */
export function utcWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

const hashKey = (key) => {
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return h >>> 0;
};

function mulberry32(seed) {
  let t = seed >>> 0;
  return function rand() {
    t = (t + 0x6D2B79F5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** The three specials this UTC week posts, same ids the SQL picks. */
export function specialsForWeek(week = utcWeekKey()) {
  const rand = mulberry32(hashKey(`special:${week}`));
  const order = SPECIAL_POOL.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order.slice(0, SPECIAL_PICK).map((i) => SPECIAL_POOL[i]);
}

export function specialById(id) {
  return SPECIAL_POOL.find((row) => row.id === id) || null;
}

const whole = (n) => Math.max(0, Math.floor(Number(n) || 0));

/** Progress the board may show. A missing stat is 0, never a guess. */
export function specialProgress(stat, counts = {}) {
  if (!STATS.has(stat)) return 0;
  return whole(counts[stat]);
}

/**
 * A board the screen may draw. Anything else is refused, so a forged
 * payload cannot put a Claim button on a job the house did not post.
 */
export function parseSpecialBoard(raw) {
  if (!raw || typeof raw !== 'object' || raw.ok !== true) return null;
  if (typeof raw.week !== 'string' || !/^\d{4}-W\d{2}$/.test(raw.week)) return null;
  if (!Array.isArray(raw.rows) || raw.rows.length !== SPECIAL_PICK) return null;
  const rows = [];
  for (const row of raw.rows) {
    const known = specialById(row?.id);
    if (!known) return null;
    if (row.stat !== known.stat || row.target !== known.target || row.coins !== known.coins) return null;
    const progress = whole(row.progress);
    rows.push(Object.freeze({
      ...known,
      progress: Math.min(known.target, progress),
      claimed: row.claimed === true,
      ready: row.claimed !== true && progress >= known.target,
    }));
  }
  return Object.freeze({ week: raw.week, rows: Object.freeze(rows) });
}

/** A claim receipt the client may credit. A chosen amount is not a grant. */
export function parseSpecialClaim(raw) {
  if (!raw || typeof raw !== 'object' || raw.ok !== true) return null;
  if (typeof raw.id !== 'string' || !specialById(raw.id)) return null;
  if (!Number.isInteger(raw.coins) || raw.coins < 0 || raw.coins > SPECIAL_COIN_CAP) return null;
  if (typeof raw.week !== 'string' || !/^\d{4}-W\d{2}$/.test(raw.week)) return null;
  return Object.freeze({
    id: raw.id,
    week: raw.week,
    coins: raw.coins,
    replay: raw.replay === true,
  });
}
