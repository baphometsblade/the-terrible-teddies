import { forwardRef, useLayoutEffect, useRef, useState } from 'react';
import { Armchair, Award, Check, ChevronDown, Footprints, Gift, Martini } from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { Medallion } from '@/components/ui/game-chrome';
import { Payout, RoomButton } from './bits';

const MARK = { catchup: Armchair, crawl: Footprints, quest: Gift, plaque: Award };

// The two whose line is said nowhere else. A level's, a plaque's and a quest's
// are on their own rows further down.
const SAYS = new Set(['catchup', 'crawl']);

// How many rows the tray lays out before it is asked: one line of them on a
// desktop. Below lg several rows wait behind a key, with what they come to.
// A player who comes back after a month has a dozen, and laid out they were
// all a phone showed, whichever corner of the room was open.
export const TRAY_ROWS = 3;
const COLUMNS = ['', '', 'lg:grid-cols-2', 'lg:grid-cols-3'];

/**
 * Everything waiting to be taken, at the top of the room whatever part of it
 * is open. Rows leave as they are taken; what the last press paid stays on the
 * tray, so there is always something under the finger that says it worked.
 *
 * `rows` are backRoomClaims.js's, `last` is { line } or null. The ref reaches
 * that line, for the focus of a row that has just gone. `quiet` keeps the brass
 * off its keys while the story's own is on the screen: one of them at a time.
 */
export const ClaimTray = forwardRef(function ClaimTray({ rows, last, quiet = false, onTake, onTakeAll }, lastRef) {
  const [all, setAll] = useState(false);
  const list = useRef(null);
  // The key that shows the rest goes once it has. The focus goes with the
  // player, to the first row that was not there before.
  const shownFrom = useRef(null);
  useLayoutEffect(() => {
    if (shownFrom.current === null) return;
    list.current?.querySelectorAll('[data-take]')[shownFrom.current]?.focus();
    shownFrom.current = null;
  }, [all]);
  const showAll = () => {
    shownFrom.current = list.current?.offsetParent ? TRAY_ROWS : 0;
    setAll(true);
  };
  if (rows.length === 0 && !last) return null;
  const shown = all ? rows : rows.slice(0, TRAY_ROWS);
  const more = rows.length - shown.length;
  const several = rows.length > 1;
  const folded = several && !all;
  const total = rows.reduce((sum, row) => ({ coins: sum.coins + row.coins, packs: sum.packs + row.packs }), { coins: 0, packs: 0 });

  return (
    <section
      aria-label="Waiting for you"
      data-claim-tray=""
      className="panel-glass trim-brass relative rounded-2xl p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_0_28px_-10px_rgba(251,191,36,0.55)] sm:p-4"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-2xl bg-[radial-gradient(ellipse_50%_90%_at_0%_0%,rgba(251,191,36,0.13),transparent_70%)]"
      />
      <div className="relative">
        {rows.length > 0 && (
          <div className="flex min-h-11 items-center gap-2.5">
            <Martini aria-hidden="true" className="h-5 w-5 shrink-0 text-brass-300" strokeWidth={2.2} />
            <h3 className="min-w-0 flex-1 font-display text-lg font-extrabold leading-tight text-brass-200">
              On the bar<span className="max-[379px]:sr-only"> for you</span>
            </h3>
            {several && (
              <RoomButton brass={!quiet} onClick={onTakeAll} data-take-all="">
                Take all {rows.length}
              </RoomButton>
            )}
          </div>
        )}
        {rows.length > 0 && (
          <ul ref={list} className={`mt-2 grid gap-2 ${COLUMNS[Math.min(shown.length, 3)]} ${folded ? 'max-lg:hidden' : ''}`}>
            {shown.map((row) => (
              <li key={row.key} className="flex items-center gap-3 rounded-xl bg-night-950/45 p-2 pl-2.5 ring-1 ring-inset ring-white/[0.07]">
                <Medallion icon={MARK[row.kind]}>
                  {row.kind === 'level'
                    ? <span className="font-display text-base font-extrabold tabular-nums text-brass-300">{row.id}</span>
                    : undefined}
                </Medallion>
                <div className="min-w-0 flex-1">
                  <p className="font-display text-[15px] font-bold leading-tight text-white">{row.name}</p>
                  {SAYS.has(row.kind) && <p className="mt-0.5 text-xs leading-snug text-plush-200">{row.line}</p>}
                  <Payout coins={row.coins} packs={row.packs} className="mt-1.5" />
                  {row.daily > 0 && (
                    <p className="mt-1 text-xs leading-snug text-plush-200">{`and ${row.daily} more coins every daily`}</p>
                  )}
                </div>
                <RoomButton
                  brass={!several && !quiet}
                  onClick={(e) => onTake(row, e.currentTarget)}
                  aria-label={row.button}
                  data-take={row.key}
                  className="shrink-0"
                >
                  {row.kind === 'plaque' ? 'Nail up' : 'Take'}
                </RoomButton>
              </li>
            ))}
          </ul>
        )}
        {folded && (
          <div className={`flex items-center gap-3 lg:justify-center ${more > 0 ? '' : 'lg:hidden'}`}>
            <Payout coins={total.coins} packs={total.packs} className="flex-1 lg:hidden" />
            <button
              type="button"
              onClick={showAll}
              className={`-mb-1.5 inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-2 font-display text-sm font-bold text-plush-100 hover:text-white lg:mt-1 ${FOCUS_OUTLINE}`}
            >
              <span className="lg:hidden">{`Show all ${rows.length}`}</span>
              <span className="max-lg:hidden">{`Show ${more} more`}</span>
              <ChevronDown aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
            </button>
          </div>
        )}
        {last && (
          <p
            ref={lastRef}
            tabIndex={-1}
            className={`flex items-center gap-2 rounded-lg px-1 text-sm font-semibold text-plush-100 ${rows.length > 0 ? 'mt-2' : 'min-h-11'} ${FOCUS_OUTLINE}`}
          >
            <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-emerald-300" strokeWidth={3} />
            {last.line}
          </p>
        )}
      </div>
    </section>
  );
});
