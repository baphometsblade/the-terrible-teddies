import { useGameStore } from '@/stores/gameStore';
import { rehydrateSave } from '@/lib/saveBinding';

/**
 * Pay a player for the achievements they had already earned when those started
 * to count (or that a path which used to skip the check let go by), and say so
 * once. Returns what was paid.
 *
 * App calls it from the sign-in's reconcile, so after the cloud save has decided
 * which save is played: it writes coins and a ledger, and a write before that
 * would make a device that is only behind look like one that moved on. The answer
 * it follows can land in a tab that has gone to the background, so it reads the
 * save again first, as every late write does, and leaves another account's alone.
 */
export const settlePastAchievements = (userId) => {
  rehydrateSave();
  const state = useGameStore.getState();
  if (!userId || state.ownerUserId !== userId) return [];
  return state.settleAchievements({ together: true });
};
