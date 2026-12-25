import { SectionHeading } from '@/components/ui/game-chrome';
import { RATE_MIN_FIGHTS } from '@/lib/fightLog';

// A win rate for each kind of fight, with the count behind it. Under
// RATE_MIN_FIGHTS there is a count and no rate: two out of two is not 100%.
const SplitPanel = ({ title, caption, labels, parts }) => {
  if (!parts.length) return null;
  return (
    <section data-split={caption}>
      <SectionHeading className="mb-1">{title}</SectionHeading>
      <p className="mb-2.5 text-xs text-plush-300">{caption}, from {RATE_MIN_FIGHTS} fights up</p>
      <ul className="panel-glass divide-y divide-white/[0.06] rounded-xl px-3.5">
        {parts.map((part) => (
          <li key={part.id} data-part={part.id} className="py-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 text-sm font-semibold text-plush-100">{labels[part.id]}</span>
              <span className="shrink-0 text-xs tabular-nums text-plush-200">
                {part.won} of {part.fights} won
                {part.rate !== null && <span className="ml-2 font-display text-base font-extrabold text-white">{part.rate}%</span>}
              </span>
            </div>
            {/* The bar repeats the rate, so it is hidden from a screen reader.
                With no rate to draw it is a dotted line, not an empty bar,
                which would read as none won. */}
            {part.rate === null ? (
              <div aria-hidden="true" className="mt-2 h-1.5 border-b-2 border-dotted border-white/15" />
            ) : (
              <div aria-hidden="true" className="mt-2 h-1.5 overflow-hidden rounded-full bg-night-950/70">
                <div className="h-full rounded-full bg-gradient-to-r from-brass-300 to-brass-500" style={{ width: `${part.rate}%` }} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};

export default SplitPanel;
