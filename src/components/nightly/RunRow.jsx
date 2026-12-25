import { Check } from 'lucide-react';
import { MiniPack, PACK_LOOK } from '@/components/PackArt';
import { RUN_RULE, runWords } from '@/lib/nightlyPoster';

const MARK = {
  won: 'bg-[color:var(--bill-ink)] text-night-950',
  next: 'text-white ring-2 ring-inset ring-[color:var(--bill-ink)]',
  ahead: 'text-plush-300 ring-1 ring-inset ring-plush-700',
};

/** One night of the run: its weekday, its number in the run, and the packs a paying one sends. */
const Night = ({ night }) => (
  <li data-night={night.night} data-state={night.state} className="flex min-w-0 flex-col items-center gap-1">
    <span className="sr-only">{runWords(night)}</span>
    <span
      aria-hidden="true"
      className={`text-[11px] leading-none ${night.state === 'next' || night.tonight ? 'font-bold text-white' : 'text-plush-300'}`}
    >
      {night.short}
    </span>
    <span
      aria-hidden="true"
      className={`grid aspect-square w-full max-w-[2rem] place-items-center rounded-full font-display font-extrabold leading-none tabular-nums ${night.night > 999 ? 'text-[9px]' : 'text-[13px]'} ${MARK[night.state]}`}
    >
      {night.state === 'won' ? <Check className="h-4 w-4" strokeWidth={3.4} /> : night.night}
    </span>
    {night.packs > 0 && (
      <span aria-hidden="true" data-pays="" className="mt-0.5 flex items-center gap-0.5 text-[11px] font-bold leading-none text-brass-300">
        <span className="text-[4.6px] min-[360px]:text-[5.6px]"><MiniPack look={PACK_LOOK.regular} /></span>
        &times;{night.packs}
      </span>
    )}
  </li>
);

/**
 * The run of nights: what it stands at, the best it has been, and the row it
 * is part of with its paying nights marked. `next` is dailyFight.js's own line
 * about the next payout.
 */
const RunRow = ({ streak, best, nights, next }) => (
  <section className="rounded-xl bg-night-900 p-3 ring-1 ring-inset ring-white/10 sm:p-4">
    <h3 className="sr-only">Your run</h3>
    <dl className="flex items-baseline gap-5">
      <div className="flex items-baseline gap-2">
        <dt className="label-caps text-plush-300">Streak</dt>
        <dd className="font-display text-2xl font-extrabold leading-none tabular-nums text-[color:var(--bill-ink)]">{streak}</dd>
      </div>
      <div className="flex items-baseline gap-2">
        <dt className="label-caps text-plush-300">Best</dt>
        <dd className="font-display text-2xl font-extrabold leading-none tabular-nums text-white">{best}</dd>
      </div>
    </dl>
    <ol aria-label="This run, night by night" className="mt-3 grid grid-cols-7">
      {nights.map((night) => <Night key={night.night} night={night} />)}
    </ol>
    <p data-nightly-next="" className="mt-2.5 text-sm font-semibold leading-snug text-brass-200">{next}</p>
    <p className="mt-0.5 text-[13px] leading-snug text-plush-300">{RUN_RULE}</p>
  </section>
);

export default RunRow;
