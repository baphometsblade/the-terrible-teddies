// A board-dealt fight reports through sync_battle_result only after its
// unlocked ticket is the latest row. If the tab dies while that ticket is
// still opening, the in-memory wait dies with it. This keeps the report on
// the device so the next visit can send it.

export const PENDING_BATTLE_SYNC_KEY = 'terrible-teddies-pending-battle-sync';

const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function readPendingBattleSync() {
  try {
    const row = JSON.parse(localStorage.getItem(PENDING_BATTLE_SYNC_KEY) || 'null');
    if (!isPlain(row) || typeof row.won !== 'boolean') return null;
    return {
      won: row.won,
      damageDealt: Number(row.damageDealt) || 0,
      healingDone: Number(row.healingDone) || 0,
      coinsEarned: Number(row.coinsEarned) || 0,
      owner: typeof row.owner === 'string' ? row.owner : null,
      gen: Number.isInteger(row.gen) ? row.gen : 0,
    };
  } catch {
    return null;
  }
}

export function rememberPendingBattleSync(row) {
  try {
    localStorage.setItem(PENDING_BATTLE_SYNC_KEY, JSON.stringify({
      won: Boolean(row.won),
      damageDealt: Number(row.damageDealt) || 0,
      healingDone: Number(row.healingDone) || 0,
      coinsEarned: Number(row.coinsEarned) || 0,
      owner: row.owner || null,
      gen: Number.isInteger(row.gen) ? row.gen : 0,
    }));
  } catch {
    /* a device that cannot write still plays; the in-memory wait remains */
  }
}

export function clearPendingBattleSync(gen = null) {
  try {
    if (gen != null) {
      const pending = readPendingBattleSync();
      if (pending && pending.gen !== gen) return;
    }
    localStorage.removeItem(PENDING_BATTLE_SYNC_KEY);
  } catch {
    /* ignore */
  }
}
