// A board-dealt fight reports through sync_battle_result only after its
// unlocked ticket is the latest row. If the tab dies while that ticket is
// still opening, the in-memory wait dies with it. This keeps each fight's
// report on the device, keyed by a per-fight id, so the next visit can send
// it and a later fight cannot wipe an earlier one.

export const PENDING_BATTLE_SYNC_KEY = 'terrible-teddies-pending-battle-sync';

const QUEUE_MAX = 16;
// Fights this page already confirmed. A caller can still hold the copy from
// before the ticket wait after the stored row is gone.
const clearedIds = new Set();
const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const newFightId = () => `fight-${Date.now()}-${Math.random().toString(16).slice(2)}`;

const asBooks = (value) => {
  if (!isPlain(value) || !Number.isInteger(value.battles)) return null;
  return {
    battles: value.battles,
    wins: Number.isInteger(value.wins) ? value.wins : null,
    losses: Number.isInteger(value.losses) ? value.losses : null,
    damage: Number.isInteger(value.damage) ? value.damage : null,
    healing: Number.isInteger(value.healing) ? value.healing : null,
  };
};

const asRow = (row) => {
  if (!isPlain(row) || typeof row.won !== 'boolean') return null;
  return {
    fightId: typeof row.fightId === 'string' && row.fightId ? row.fightId : newFightId(),
    won: row.won,
    damageDealt: Number(row.damageDealt) || 0,
    healingDone: Number(row.healingDone) || 0,
    coinsEarned: Number(row.coinsEarned) || 0,
    owner: typeof row.owner === 'string' && row.owner ? row.owner : null,
    battlesBefore: Number.isInteger(row.battlesBefore) ? row.battlesBefore : null,
    verified: Boolean(row.verified),
    attempted: Boolean(row.attempted),
    sentBooks: asBooks(row.sentBooks),
  };
};

const readRaw = () => {
  try {
    return JSON.parse(localStorage.getItem(PENDING_BATTLE_SYNC_KEY) || 'null');
  } catch {
    return null;
  }
};

const writeRows = (rows) => {
  try {
    if (!rows.length) localStorage.removeItem(PENDING_BATTLE_SYNC_KEY);
    else localStorage.setItem(PENDING_BATTLE_SYNC_KEY, JSON.stringify({ v: 2, rows }));
    return true;
  } catch {
    return false;
  }
};

const rowsFromRaw = (raw) => {
  if (Array.isArray(raw?.rows)) return raw.rows.map(asRow).filter(Boolean);
  const one = asRow(raw);
  return one ? [one] : [];
};

const needsRewrite = (raw, rows) => {
  if (!rows.length) return false;
  if (!Array.isArray(raw?.rows)) return true;
  return raw.rows.some((row, i) => (
    !row || typeof row.fightId !== 'string' || !row.fightId || row.fightId !== rows[i]?.fightId
  ));
};

/** Every report still waiting, oldest first. An older single-row save is one row. */
export function readPendingBattleSyncs() {
  const raw = readRaw();
  const rows = rowsFromRaw(raw);
  // A previous client stored no fightId. Inventing one on every read made
  // flush look the row up under a new id and skip it. Write the id back once.
  if (needsRewrite(raw, rows)) writeRows(rows);
  return rows;
}

/** The oldest waiting report, or null. Kept for callers that flush one at a time. */
export function readPendingBattleSync() {
  return readPendingBattleSyncs()[0] || null;
}

export function rememberPendingBattleSync(row) {
  const next = asRow(row);
  if (!next) return null;
  const held = readPendingBattleSyncs();
  const prior = held.find((item) => item.fightId === next.fightId);
  // A second remember of the same fight must not drop the snapshot taken
  // before a send. A reload reads that snapshot and will not send again.
  if (prior?.attempted && !next.attempted) {
    next.attempted = true;
    next.sentBooks = prior.sentBooks;
  }
  const rows = held.filter((item) => item.fightId !== next.fightId);
  const theirs = rows.filter((item) => (item.owner ?? null) === next.owner);
  const over = theirs.slice(0, Math.max(0, theirs.length + 1 - QUEUE_MAX));
  writeRows([
    ...rows.filter((item) => !over.includes(item)),
    next,
  ]);
  return next;
}

/** Note that this fight's RPC went out, and the books as they stood then. */
export function markPendingAttempt(fightId, sentBooks) {
  const rows = readPendingBattleSyncs();
  const next = rows.map((row) => (
    row.fightId === fightId
      ? { ...row, attempted: true, sentBooks: asBooks(sentBooks) }
      : row
  ));
  writeRows(next);
  return next.find((row) => row.fightId === fightId) || null;
}

/**
 * Drop one fight's report. With no id, drop the lot (tests and a full reset).
 * A late ack from fight A must not clear fight B.
 */
export function clearPendingBattleSync(fightId = null) {
  try {
    if (fightId == null) {
      localStorage.removeItem(PENDING_BATTLE_SYNC_KEY);
      clearedIds.clear();
      return;
    }
    clearedIds.add(fightId);
    writeRows(readPendingBattleSyncs().filter((row) => row.fightId !== fightId));
  } catch {
    /* ignore */
  }
}

/** True when this page already confirmed and dropped that fight. */
export function pendingReportCleared(fightId) {
  return clearedIds.has(fightId);
}

export { newFightId };
