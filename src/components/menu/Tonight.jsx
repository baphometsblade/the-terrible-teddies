import { useEffect, useId, useRef, useState } from 'react';
import {
  BedDouble, ChevronRight, DoorOpen, Gift, LibraryBig, Moon, Package, PartyPopper, Target, Trophy,
} from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { focusWhenReady } from '@/lib/screenFocus';
import { pickLine } from '@/lib/mgmtNotes';
import { QUIET_LINES, TONIGHT_HEADING, TONIGHT_SUB } from '@/lib/tonight';

const ICONS = {
  gift: Gift,
  nightstand: BedDouble,
  streak: Moon,
  nightly: Moon,
  challenges: Target,
  pass: Trophy,
  album: LibraryBig,
  short: LibraryBig,
  backroom: DoorOpen,
  night: PartyPopper,
  packs: Package,
};

// As many columns as there are things, so the row is always full.
const COLUMNS = { 1: '', 2: 'md:grid-cols-2', 3: 'md:grid-cols-3' };

/**
 * The menu's short list: at most three things there really are to do now, each
 * a press from where it happens (src/lib/tonight.js picks them). With nothing
 * to do it says so, in the House's words, and has no controls.
 *
 * `go` maps an item's `to` onto what opens it.
 */
const Tonight = ({ items, go }) => {
  const headingId = useId();
  const [quiet] = useState(() => pickLine(QUIET_LINES));

  // Slots are keyed by their place, not by what is in them, so the button
  // that opened a dialog is still here when its claim has moved the next thing
  // up, and the dialog can hand the focus back to it. When the list has got
  // too short for that, the focus goes to the last thing on it, or to the line
  // that says there is nothing, once the dialog has closed (screenFocus.js:
  // only if it has been lost, so never from where the player has put it).
  const count = items.length;
  const drawn = useRef(count);
  useEffect(() => {
    const shorter = count < drawn.current;
    drawn.current = count;
    if (!shorter || !document.documentElement.hasAttribute('data-dialog')) return undefined;
    return focusWhenReady(count ? `[data-tonight-slot="${count - 1}"]` : '[data-tonight-quiet]');
  }, [count]);

  return (
    <section
      aria-labelledby={headingId}
      data-tonight={count}
      className="panel-glass relative z-10 mx-auto w-full max-w-6xl rounded-2xl p-2.5 md:p-3 lg:flex lg:items-center lg:gap-4"
    >
      <div className="flex items-baseline justify-between gap-3 px-1 lg:w-40 lg:shrink-0 lg:flex-col lg:items-start lg:justify-center lg:gap-0.5 lg:px-2">
        <h2 id={headingId} className="font-display text-lg font-extrabold leading-tight text-white lg:text-xl">{TONIGHT_HEADING}</h2>
        {count > 0 && <p className="text-xs leading-snug text-plush-300">{TONIGHT_SUB}</p>}
      </div>
      {count > 0 ? (
        <ul className={`mt-1.5 grid gap-1.5 md:mt-2 md:gap-2 lg:mt-0 lg:flex-1 ${COLUMNS[count] ?? ''}`}>
          {items.map((item, slot) => {
            const Icon = ICONS[item.id];
            return (
              <li key={slot} className="min-w-0">
                <button
                  type="button"
                  data-tonight-item={item.id}
                  data-tonight-slot={slot}
                  onClick={() => go[item.to]?.()}
                  // Called by the plain fact; what it pays, and what the House
                  // makes of it, are its description.
                  aria-labelledby={`${headingId}-t${slot}`}
                  aria-describedby={`${headingId}-d${slot}`}
                  className={`btn-glass relative flex h-full min-h-[3.25rem] w-full items-center gap-3 rounded-xl px-3 py-1.5 text-left md:min-h-[3.75rem] md:py-2 md:max-lg:gap-2.5 ${slot === 0 ? 'trim-brass' : ''} ${FOCUS_OUTLINE}`}
                >
                  <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brass-400/15 ring-1 ring-brass-300/40">
                    <Icon className="h-[18px] w-[18px] text-brass-300" strokeWidth={2.2} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span id={`${headingId}-t${slot}`} className="block font-display text-[15px] font-extrabold text-balance leading-tight text-white">{item.title}</span>
                    <span id={`${headingId}-d${slot}`} className="mt-0.5 block text-xs font-semibold text-pretty leading-snug text-plush-300">
                      {item.pays && <span className="text-brass-200">{item.pays}. </span>}
                      {item.quip}
                    </span>
                  </span>
                  {/* Decoration: where a slot is narrow the width goes to the words. */}
                  <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-plush-300 max-[359px]:hidden md:max-xl:hidden" strokeWidth={2.6} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p data-tonight-quiet="" tabIndex={-1} className="mt-1 px-1 text-sm leading-snug text-plush-200 outline-none lg:mt-0">{quiet}</p>
      )}
    </section>
  );
};

export default Tonight;
