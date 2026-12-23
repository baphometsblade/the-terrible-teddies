import { useEffect, useRef, useState } from 'react';
import { localDateKey } from '@/lib/dailyFight';
import { clockWords, nextTick, untilNextNight } from '@/lib/nightlyPoster';

/**
 * How long tonight has left, on the player's own clock: the night turns over
 * at their midnight, where localDateKey changes, whatever the zone and
 * whatever the clocks do that night. It keeps its own state so the last hour's
 * seconds redraw this line and not the poster around it.
 *
 * `onNight(key)` is told the key whenever the day it reads is not the one it
 * read before: at midnight, or when a tab left open overnight comes back.
 * A timer to a screen reader (role="timer" is not announced as it runs).
 */
const NightClock = ({ label, onNight, className = '' }) => {
  const [left, setLeft] = useState(() => untilNextNight());
  const tell = useRef(onNight);
  tell.current = onNight;

  useEffect(() => {
    let timer = 0;
    let day = localDateKey();
    const read = () => {
      clearTimeout(timer);
      const now = new Date();
      const ms = untilNextNight(now);
      setLeft(ms);
      const today = localDateKey(now);
      if (today !== day) {
        day = today;
        tell.current?.(today);
      }
      timer = setTimeout(read, nextTick(ms));
    };
    read();
    // A sleeping laptop's timers are late; coming back is when it matters.
    document.addEventListener('visibilitychange', read);
    window.addEventListener('focus', read);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', read);
      window.removeEventListener('focus', read);
    };
  }, []);

  return (
    <p data-nightly-clock="" className={className}>
      {label}{' '}
      <span role="timer" className="whitespace-nowrap font-display text-[15px] font-extrabold tabular-nums text-white">
        {clockWords(left)}
      </span>
    </p>
  );
};

export default NightClock;
