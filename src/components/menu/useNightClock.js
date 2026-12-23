import { useEffect, useState } from 'react';
import { msToNextNight, nightKey } from '@/lib/tonight';

/**
 * Draws the menu again when the clock changes what is on it: at midnight, at
 * the hour an event starts or ends, and when the pass's season turns. A menu
 * left open would otherwise go on offering Happy Hour after the Back Room had
 * stopped pouring it.
 *
 * One timeout to the next such moment, not an interval, and a look when the
 * tab comes back into view (a sleeping laptop fires no timers). Returns what
 * the clock says is on (nightKey), which changes exactly then.
 */
export const useNightClock = () => {
  const [key, setKey] = useState(() => nightKey());
  useEffect(() => {
    let timer = 0;
    const read = () => setKey(nightKey());
    const arm = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => { read(); arm(); }, msToNextNight());
    };
    const onVisible = () => {
      if (document.visibilityState === 'hidden') return;
      read();
      arm();
    };
    arm();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return key;
};
