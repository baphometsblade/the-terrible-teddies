import { useEffect, useId, useState } from 'react';
import { countdownMs, formatCountdown, opensInMs, refreshPackSeasons, seasonComingUp, seasonOnTheFloor } from '@/lib/seasons';
import { useSeasonClock, useSeasonSnapshot } from '@/hooks/useSeasonSnapshot';
import { useGameStore } from '@/stores/gameStore';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { DOOR_BUTTON, DOOR_DUE, DOOR_KICKER, DOOR_ODDS, DOOR_UNKNOWN, DOOR_WAIT, doorClock } from '@/lib/seasonDoorCopy';
import { FLOOR_BUTTON, FLOOR_DUE, FLOOR_KICKER, floorClock, floorProgress, ownedOf } from '@/lib/seasonFloorCopy';
import { PARTY_DONE, PARTY_SEE, partyShut } from '@/lib/partyDoor';
import { usePartyDoor } from '@/hooks/usePartyDoor';

const BANNER = '/seasons/naughty-list-banner.webp';

/**
 * The party on the menu.
 *
 * An active season counts down to the server's ends_at and says how many of
 * its cards are already held. A staff preview says the packs are still
 * waiting. An upcoming row counts down to starts_at. The laptop's date is
 * not read, and nothing here grants, deals or boosts: a countdown that runs
 * out only asks the server again. Hidden when the server has no row to show,
 * so an ordinary night does not move the Battle button. The banner sits
 * under that button.
 */
const SeasonBanner = ({ onOpen }) => {
  const snap = useSeasonSnapshot();
  const floor = seasonOnTheFloor(snap);
  const coming = seasonComingUp(snap);
  const season = floor || coming;
  const upcoming = Boolean(coming);
  const headingId = useId();
  const [art, setArt] = useState(true);
  const seasonId = season?.id || '';
  const mode = season?.status || '';
  const serverNow = snap.serverNow;
  const elapsed = useSeasonClock(seasonId, serverNow, mode);
  const ownedCards = useGameStore((state) => state.ownedCards);
  const { door } = usePartyDoor();

  useEffect(() => {
    if (import.meta.env.MODE === 'test') return undefined;
    refreshPackSeasons();
    // A tab that slept past the door re-asks. The answer, not the wake-up
    // clock, is what can open the season.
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
    // Hitting zero is a reason to ask again, never a reason to open locally.
    // A preview is a costume. While the server is still saying upcoming, ask
    // on a slow tick instead of once per answer: each answer carries a new
    // server_now, and treating that as a new question would poll in a loop.
    if (!due || !seasonId || mode === 'preview') return undefined;
    if (import.meta.env.MODE === 'test') return undefined;
    refreshPackSeasons();
    const id = setInterval(() => refreshPackSeasons(), 30_000);
    return () => clearInterval(id);
  }, [due, seasonId, mode]);

  if (!season) return null;

  const preview = mode === 'preview';
  const openClock = left == null || left <= 0 ? '' : formatCountdown(left);
  const upcomingClock = left == null ? null : left <= 0 ? '' : formatCountdown(left);
  const state = upcoming ? 'upcoming' : preview ? 'preview' : 'active';
  const held = ownedOf(season.card_ids, ownedCards);
  const progress = floorProgress(held, season.card_ids.length);

  return (
    <section
      className="relative z-10 mx-auto mt-4 w-full max-w-6xl overflow-hidden rounded-2xl panel-glass bg-night-950"
      aria-labelledby={headingId}
      data-season-state={state}
      style={{
        backgroundImage: art ? 'none' : 'linear-gradient(90deg, rgba(127,29,29,0.35), rgba(6,78,59,0.28))',
      }}
    >
      {/* The picture stands where nothing is written: above the button on a
          phone, between the words and the button from md. The dark is a fade,
          solid under the words and nearly gone over the bear (less so while
          his door is shut), whose face the crop is set by. */}
      {art && (
        <div className="pointer-events-none absolute bottom-[4.25rem] left-1/4 right-0 top-0 md:bottom-0 md:left-auto md:right-44 md:w-[26rem]" aria-hidden="true">
          <img
            src={BANNER}
            alt=""
            width={1344}
            height={768}
            decoding="async"
            fetchPriority="low"
            loading="lazy"
            className="h-full w-full object-cover object-[50%_12%]"
            onError={() => setArt(false)}
          />
          <div
            data-season-fade=""
            className={`absolute inset-0 bg-gradient-to-r from-night-950 from-25% to-55% ${upcoming ? 'to-night-950/50' : 'to-night-950/20'}`}
          />
          {/* Its far edge, so it melts into the panel: the bottom on a phone,
              the button's side from md. */}
          <div className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-night-950 to-transparent md:inset-y-0 md:left-auto md:right-0 md:h-auto md:w-20 md:bg-gradient-to-l" />
        </div>
      )}
      <div className="relative flex flex-col gap-3 px-4 py-3 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0 max-w-[64%] md:max-w-[22rem]">
          <p className={`label-caps ${upcoming ? 'text-brass-200' : 'text-red-200'}`}>
            {upcoming ? DOOR_KICKER : preview ? 'Limited' : FLOOR_KICKER}
          </p>
          <h2 id={headingId} className="font-display text-xl font-extrabold leading-tight text-white">{season.name}</h2>
          {upcoming ? (
            <>
              {upcomingClock ? (
                <p className="font-display text-lg font-extrabold tabular-nums leading-tight text-brass-200" data-season-clock>
                  {doorClock(upcomingClock)}
                </p>
              ) : (
                <p className="text-sm leading-snug text-plush-200">{upcomingClock === '' ? DOOR_DUE : DOOR_UNKNOWN}</p>
              )}
              {upcomingClock ? (
                <p className="text-sm leading-snug text-plush-200">{DOOR_WAIT} {DOOR_ODDS}</p>
              ) : null}
            </>
          ) : preview ? (
            <p className="text-sm leading-snug text-plush-200">Preview. Packs still wait for the server.</p>
          ) : (
            <>
              {openClock ? (
                <p className="font-display text-lg font-extrabold tabular-nums leading-tight text-brass-200" data-season-clock>
                  {floorClock(openClock)}
                </p>
              ) : (
                <p className="text-sm leading-snug text-plush-200">{left === 0 ? FLOOR_DUE : 'On the floor.'}</p>
              )}
              {progress ? (
                <p className="text-sm leading-snug text-plush-200" data-season-progress>{progress}</p>
              ) : null}
              {door?.open && !upcoming && !preview ? (
                <p className="text-sm leading-snug text-plush-100" data-party-door="">
                  {door.claimed ? PARTY_DONE : partyShut(door.night, door.nights)}
                </p>
              ) : null}
            </>
          )}
        </div>
        {onOpen && (
          <button
            type="button"
            onClick={onOpen}
            className={`btn-glass h-11 w-full shrink-0 rounded-xl px-4 font-display text-sm font-bold md:w-auto ${FOCUS_OUTLINE}`}
          >
            {upcoming ? DOOR_BUTTON : (door?.open && !door.claimed && !preview ? PARTY_SEE : FLOOR_BUTTON)}
          </button>
        )}
      </div>
    </section>
  );
};

export default SeasonBanner;
