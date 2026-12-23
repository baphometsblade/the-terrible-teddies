import { useEffect, useState } from 'react';
import { useDialog } from '@/hooks/useDialog';
import { useSeasonSnapshot } from '@/hooks/useSeasonSnapshot';
import { SCRIM_PAD } from '@/lib/safeArea';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { DOUBLE_PRESS_MS, ignoreKeyRepeat } from '@/lib/keyRepeat';
import { seasonCrew } from '@/lib/seasons';
import { NIGHTLY_SHARE } from '@/lib/social/nightlyShare';
import { DialogClose } from '@/components/ui/game-chrome';
import { dailyFightFor, liveNightlyStreak, localDateKey, nightlyNextLine, resolveCrew } from '@/lib/dailyFight';
import { billing, comingNights, lookFor, nightDay, ruleGlance, runRow } from '@/lib/nightlyPoster';
import { ALL_CARDS } from '@/stores/gameStore';
import ComingNights from './nightly/ComingNights';
import NightClock from './nightly/NightClock';
import Poster from './nightly/Poster';
import RuleGlance from './nightly/RuleGlance';
import RunRow from './nightly/RunRow';
import NightlyShare from './NightlyShare';

const ACTION = `inline-flex h-12 items-center justify-center rounded-xl px-4 font-display font-bold ${FOCUS_OUTLINE}`;

// The panel's last row. A sticky box is held inside the scrim's padding
// (SCRIM_PAD), and the poster would show through that strip under the button,
// so the row reaches over it to the edge of the screen and pads itself by the
// same amount, notch and all.
const FOOT =
  '-bottom-[calc(0.75rem+env(safe-area-inset-bottom))] pb-[calc(0.75rem+env(safe-area-inset-bottom))] ' +
  'sm:-bottom-[calc(1.5rem+env(safe-area-inset-bottom))] sm:pb-[calc(1.5rem+env(safe-area-inset-bottom))]';

/**
 * The fight on the poster. It is the one App dealt it for as long as that is
 * tonight's; once the player's own day has turned over it is the new night's,
 * worked out here the way App works it out at the press, so the poster and the
 * fight behind the button are never two different nights.
 */
const useTonight = (fight, snapshot) => {
  const [today, setToday] = useState(() => localDateKey());
  const [opened] = useState(today);
  const tonight = fight.key === today ? fight : dailyFightFor(new Date(), seasonCrew(snapshot));
  return { tonight, today, setToday, turned: today !== opened };
};

/**
 * The briefing for tonight's fight, as the poster it deserves. `fight` is
 * dailyFightFor(). `record` is what the save already has for this device. One
 * sitting: once a result is stored for this key there is no seat to take, and
 * the poster wears the result instead of the night's stamp.
 *
 * The Streak is the live one (a streak that has died reads 0, not its old
 * number), and the line under the row names the next paying night, open or
 * sat. A sat night can be shared from here too (NightlyShare): the result, the
 * streak and a link, never the rules or the crew printed above it.
 *
 * The last row of the panel (the seat, or Share) sticks to the bottom of the
 * screen while the rest scrolls under it, so the one thing to press is on the
 * first screen of the shortest phone.
 */
const DailyFight = ({ fight, record, onClose, onStart }) => {
  const ref = useDialog(onClose);
  const snapshot = useSeasonSnapshot();
  const { tonight, today, setToday, turned } = useTonight(fight, snapshot);
  // One sitting a night, so the second tap of the double tap that opened the
  // briefing must not be the one that takes it. Nor the one that turned it over
  // at midnight: a new night's seat is as dead at first as a new briefing's.
  const [armedFor, setArmedFor] = useState('');
  const armed = armedFor === tonight.key;
  useEffect(() => {
    const t = setTimeout(() => setArmedFor(tonight.key), DOUBLE_PRESS_MS);
    return () => clearTimeout(t);
  }, [tonight.key]);

  const result = record?.dailyKey === tonight.key ? record?.dailyResult : null;
  const sat = result === 'win' || result === 'loss';
  const look = lookFor(tonight.modifier);
  const bill = billing(resolveCrew(tonight.crew, ALL_CARDS));
  const day = nightDay(tonight.key);

  // Midnight can pass between the last tick and the press. Then the press
  // turns the poster over and starts nothing: App would deal the new night,
  // and this player has only read the old one.
  const takeSeat = () => {
    const now = localDateKey();
    if (now !== today) setToday(now);
    else onStart();
  };

  const rule = (
    <RuleGlance rules={tonight.modifier.rules} glance={ruleGlance(tonight.modifier, bill.lead)} icon={look.icon} />
  );

  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label="Nightly"
      className={`fixed inset-0 z-50 dialog-scrim flex items-start justify-center overflow-y-auto ${SCRIM_PAD}`}
    >
      <div
        data-night={tonight.modifier.id}
        className="relative my-auto w-full max-w-md rounded-2xl dialog-panel md:grid md:max-w-4xl md:grid-cols-[42%_58%]"
        style={{ '--bill-ink': look.ink, '--bill-ground': look.ground }}
      >
        {/* Over the art on a phone's width there is a face under every corner,
            so the date, the clock and Close have a strip of their own; beside
            the poster they head the other column. */}
        <div
          className="flex items-center justify-between gap-3 rounded-t-2xl bg-[color:var(--bill-ground)] py-1.5 pl-4 pr-1.5 sm:pl-5 md:absolute md:left-[42%] md:right-0 md:top-0 md:bg-transparent md:py-3 md:pr-3"
        >
          <div className="min-w-0 text-[13px] leading-tight text-plush-200">
            <p className="font-display font-bold text-white md:text-lg md:leading-tight">
              <span className="md:hidden">{day.short}</span>
              <span className="hidden md:inline">{day.weekday}</span>
              {' '}{day.date}
            </p>
            <NightClock label={sat ? 'Next fight in' : 'Seat closes in'} onNight={setToday} />
          </div>
          <DialogClose label="Close nightly" onClick={onClose} />
        </div>
        <Poster
          fight={tonight}
          look={look}
          bill={bill}
          stamp={sat ? NIGHTLY_SHARE.title[result] : look.stamp}
          sat={sat}
        />
        <p role="status" className="sr-only">{turned ? 'Midnight has passed. A new fight is up.' : ''}</p>

        {/* No box of its own under the poster, or the last row could not rise
            past its top edge and would hang below the fold of a phone held
            sideways. Beside the poster it is the other column. */}
        <div className="contents md:flex md:min-w-0 md:flex-col">
          <div className="grid gap-3 px-3 pt-3 sm:px-5 md:pt-[4.375rem]">
            {sat ? (
              <p className="text-sm font-semibold leading-snug text-plush-100" role="status">
                {result === 'win'
                  ? 'You already won tonight. The seat is cold until tomorrow.'
                  : 'You already sat tonight. Come back tomorrow.'}
              </p>
            ) : rule}
            <RunRow
              streak={liveNightlyStreak(record, tonight.key)}
              best={record?.dailyBest || 0}
              nights={runRow(record, tonight.key)}
              next={nightlyNextLine(record, tonight.key)}
            />
            <ComingNights nights={comingNights(tonight.key, snapshot)} />
            {sat && rule}
          </div>
          <div
            data-nightly-foot=""
            className={`sticky z-10 mt-auto rounded-b-2xl bg-gradient-to-t from-night-950 from-70% to-transparent px-3 pt-5 sm:px-5 md:rounded-bl-none ${FOOT}`}
          >
            {sat ? (
              <NightlyShare
                nightKey={tonight.key}
                dailyKey={record.dailyKey}
                dailyResult={record.dailyResult}
                dailyStreak={record.dailyStreak}
                dailyBest={record.dailyBest}
                className={`${ACTION} btn-glass w-full gap-2`}
              />
            ) : (
              <button
                type="button"
                className={`${ACTION} btn-brass w-full text-lg ${armed ? '' : 'pointer-events-none'}`}
                onClick={armed ? takeSeat : undefined}
                onKeyDown={ignoreKeyRepeat}
              >
                Take the seat
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default DailyFight;
