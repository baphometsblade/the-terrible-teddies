import { useEffect, useState, useSyncExternalStore } from 'react';
import { getSeasonSnapshot, seasonComingUp, seasonOnTheFloor, subscribeSeasons, visibleSeasons } from '@/lib/seasons';

export const useSeasonSnapshot = () => useSyncExternalStore(subscribeSeasons, getSeasonSnapshot, getSeasonSnapshot);

/**
 * Milliseconds since this answer arrived, on a monotonic clock. A new
 * server_now or a new status starts it again. The laptop's date is not read.
 */
export const useSeasonClock = (seasonId, serverNow, mode = '') => {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!seasonId) return undefined;
    const started = performance.now();
    setElapsed(0);
    const id = setInterval(() => setElapsed(performance.now() - started), 1000);
    return () => clearInterval(id);
  }, [seasonId, serverNow, mode]);
  return elapsed;
};

export const useVisibleSeasons = () => visibleSeasons(useSeasonSnapshot());

export const useSeasonOnTheFloor = () => seasonOnTheFloor(useSeasonSnapshot());

export const useSeasonComingUp = () => seasonComingUp(useSeasonSnapshot());
