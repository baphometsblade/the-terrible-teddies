import { useState } from 'react';
import { SectionHeading } from '@/components/ui/game-chrome';
import { ALL_CARDS } from '@/stores/gameStore';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { asidesFor, fightWords, ruleWords, SLATE_HEADINGS, whenWords } from '@/lib/slateLines';

const SHOWN = 10;
const nameOf = (id) => (id === undefined ? null : ALL_CARDS.find((card) => String(card.id) === String(id))?.name ?? null);

// The fights themselves, newest first, each in one plain sentence. The House
// has a word about two of them at most.
const FightList = ({ rows, now }) => {
  const [open, setOpen] = useState(false);
  const newest = [...rows].reverse();
  const shown = open ? newest : newest.slice(0, SHOWN);
  // Picked from the short list, so opening it adds fights and changes nothing.
  const asides = asidesFor(newest.slice(0, SHOWN));
  return (
    <section data-fights="">
      <SectionHeading className="mb-1">{SLATE_HEADINGS.recent}</SectionHeading>
      <p className="mb-2.5 text-xs text-plush-300">{rows.length === 1 ? 'Your last fight' : 'Your fights, newest first'}</p>
      <ul className="panel-glass divide-y divide-white/[0.06] rounded-xl px-3.5">
        {shown.map((row, i) => {
          const more = [ruleWords(row), nameOf(row.b) && `Best bear: ${nameOf(row.b)}`].filter(Boolean).join(' · ');
          const said = asides.get(row);
          return (
            <li key={`${row.t}-${newest.length - i}`} data-fight={row.w ? 'won' : 'lost'} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 py-2.5">
              <span
                aria-hidden="true"
                className={`mt-0.5 grid h-6 w-6 place-items-center rounded-md font-display text-xs font-extrabold leading-none ${row.w
                  ? 'bg-emerald-300 text-night-950' : 'border-2 border-red-300/80 text-red-200'}`}
              >
                {row.w ? 'W' : 'L'}
              </span>
              <div className="min-w-0 text-xs text-plush-300">
                <div className="sm:flex sm:items-baseline sm:justify-between sm:gap-4">
                  <p className="min-w-0 text-sm text-plush-100 [text-wrap:pretty]">{fightWords(row)}</p>
                  <p className="mt-0.5 shrink-0 tabular-nums sm:mt-0">{whenWords(row.t, now)}</p>
                </div>
                {more && <p className="mt-0.5">{more}</p>}
                {said && <p data-aside="" className="mt-0.5 italic text-brass-200">{said}</p>}
              </div>
            </li>
          );
        })}
      </ul>
      {rows.length > SHOWN && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
          className={`btn-glass mt-3 h-11 w-full rounded-xl font-display text-sm font-bold text-plush-100 ${FOCUS_OUTLINE}`}
        >
          {open ? `Show the last ${SHOWN}` : `Show all ${rows.length} fights`}
        </button>
      )}
    </section>
  );
};

export default FightList;
