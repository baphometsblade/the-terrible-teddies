import { useEffect } from 'react';
import { countdownMs, formatCountdown, opensInMs, refreshPackSeasons, seasonComingUp, seasonOnTheFloor } from '@/lib/seasons';
import { useSeasonClock, useSeasonSnapshot } from '@/hooks/useSeasonSnapshot';
import { seasonTease } from '@/lib/seasonTease';

// The same sign the menu hangs under Battle, said in one line on the way in.
// Anon may ask open_card_pack. No row, no line: the laptop clock is not a
// season. Nothing here grants, deals or posts odds.
const SeasonLine = () => {
  const snap = useSeasonSnapshot();
  const floor = seasonOnTheFloor(snap);
  const coming = seasonComingUp(snap);
  const season = floor || coming;
  const upcoming = Boolean(coming);
  const seasonId = season?.id || '';
  const mode = season?.status || '';
  const serverNow = snap.serverNow;
  const elapsed = useSeasonClock(seasonId, serverNow, mode);

  useEffect(() => {
    if (import.meta.env.MODE === 'test') return undefined;
    refreshPackSeasons();
    const onVis = () => {
      if (document.visibilityState === 'visible') refreshPackSeasons();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const left = !season ? null : upcoming
    ? opensInMs(season, serverNow, elapsed)
    : countdownMs(season, serverNow, elapsed);
  const due = left === 0;

  useEffect(() => {
    if (!due || !seasonId || mode === 'preview') return undefined;
    if (import.meta.env.MODE === 'test') return undefined;
    refreshPackSeasons();
    const id = setInterval(() => refreshPackSeasons(), 30_000);
    return () => clearInterval(id);
  }, [due, seasonId, mode]);

  if (!season) return null;

  const clock = left == null ? null : left <= 0 ? '' : formatCountdown(left);
  const line = seasonTease({
    name: season.name,
    upcoming,
    preview: mode === 'preview',
    clock,
  });
  if (!line) return null;

  return (
    <p className="mt-3 max-w-sm text-center text-sm leading-snug text-plush-200" data-season-tease={upcoming ? 'upcoming' : mode === 'preview' ? 'preview' : 'active'}>
      {line}
    </p>
  );
};

export default SeasonLine;
