import { useGameStore } from '@/stores/gameStore';
import { rehydrateSave } from '@/lib/saveBinding';

// Whether a finished match may be written into the save by this tab.
//
// The result comes down a socket, so it can land in a tab nobody has touched for
// a while: the save is read again first, or this tab's old copy of it would go
// over what another tab has earned since (CLAUDE.md, "Two tabs"). It is not
// written at all into a save that has changed hands since the pub was opened.
// And a match shown in two tabs of one account is one match: the first to get
// here takes it, under a mark kept beside the save.

const KEY = 'terrible-teddies-pub-booked';
const KEPT = 20;

const marks = () => {
  try {
    const list = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
};

/**
 * @param {string} matchId
 * @param {string|null} playedBy whose save the pub was opened on
 * @returns {boolean} true once per match and account; the caller books it then
 */
export const takeMatch = (matchId, playedBy) => {
  rehydrateSave();
  const owner = useGameStore.getState().ownerUserId ?? null;
  if (playedBy && owner !== playedBy) return false;
  const mark = `${owner}:${matchId}`;
  const list = marks();
  if (list.includes(mark)) return false;
  try {
    localStorage.setItem(KEY, JSON.stringify([...list, mark].slice(-KEPT)));
  } catch { /* storage that takes nothing takes no second tab's save either */ }
  return true;
};
