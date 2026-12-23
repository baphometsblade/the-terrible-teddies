import { Bomb, PawPrint, Sparkles, Zap } from 'lucide-react';
import { RARITY_METAL, RARITY_ORDER } from '@/lib/rarity';
import { SHAPE_COPY, shapeWords } from './deckCopy';

// The kinds in the order they stack, bears at the foot. The three fills were
// checked for colour-blind separation on this well, and each kind also has its
// icon and its count beside the bars, so no fill has to be told apart alone.
const KINDS = [
  { type: 'action', Icon: PawPrint, tone: 'text-amber-300', fill: 'bg-amber-400' },
  { type: 'trap', Icon: Bomb, tone: 'text-purple-300', fill: 'bg-purple-400' },
  { type: 'special', Icon: Sparkles, tone: 'text-cyan-300', fill: 'bg-cyan-400' },
];

// How many cards fill a column's height. Four until a column is taller, so the
// bricks keep their size while an ordinary deck is built.
const SCALE = 4;

/**
 * The deck's shape: a brick a card, piled by what it costs, and the split of
 * bears, traps and specials. The picture is aria-hidden and the sentence under
 * it says the same thing.
 */
const DeckShape = ({ shape, className = '' }) => {
  const tallest = Math.max(SCALE, ...shape.curve.map((col) => col.total));
  return (
    <div data-deck-shape="" className={className}>
      <p className="sr-only">{shapeWords(shape)}</p>
      <div aria-hidden="true">
        <div className="flex items-stretch gap-3">
          <div className="min-w-0 flex-1">
            <div className="grid grid-cols-6 gap-1">
              {shape.curve.map((col) => (
                <div key={col.label} data-cost={col.label} className="flex flex-col">
                  <span className={`h-3.5 text-center font-display text-xs font-extrabold leading-none tabular-nums ${col.total ? 'text-white' : 'text-transparent'}`}>
                    {col.total}
                  </span>
                  <span className="flex h-12 flex-col-reverse gap-0.5 rounded-t-[3px] bg-white/[0.04] shadow-[inset_0_-1px_0_rgba(255,255,255,0.18)]">
                    {KINDS.flatMap(({ type, fill }) => Array.from({ length: col[type] }, (_, i) => (
                      <span key={`${type}-${i}`} data-brick={type} className={`rounded-[2px] ${fill}`} style={{ height: `calc(${100 / tallest}% - 2px)` }} />
                    )))}
                  </span>
                  <span className="mt-1 text-center text-[11px] font-semibold leading-none tabular-nums text-plush-300">{col.label}</span>
                </div>
              ))}
            </div>
          </div>
          <ul className="flex w-[6.25rem] shrink-0 flex-col justify-between">
            {KINDS.map(({ type, Icon, tone }) => {
              const [one, many] = SHAPE_COPY.types[type];
              return (
                <li key={type} data-kind={type} className="flex items-center gap-1.5 text-xs font-semibold capitalize leading-none text-plush-200">
                  <Icon className={`h-3.5 w-3.5 shrink-0 ${tone}`} strokeWidth={2.4} />
                  <span className="w-[1.1rem] text-right font-display text-base font-extrabold leading-none tabular-nums text-white">{shape.types[type]}</span>
                  {shape.types[type] === 1 ? one : many}
                </li>
              );
            })}
          </ul>
        </div>
        <div className="mt-2.5 flex h-4 items-center justify-between gap-3 text-xs font-semibold leading-none text-plush-300">
          <span className="flex items-center gap-1">
            {SHAPE_COPY.average}
            <Zap className="ml-0.5 h-3.5 w-3.5 text-brass-300" fill="currentColor" strokeWidth={1.5} />
            <span className="font-display text-base font-extrabold leading-none tabular-nums text-brass-300">
              {shape.total ? shape.average.toFixed(1) : 0}
            </span>
          </span>
          <span className="flex items-center gap-2">
            {RARITY_ORDER.filter((tier) => shape.rarity[tier] > 0).map((tier) => (
              <span key={tier} title={tier} className="flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-full ring-1 ring-black/40" style={{ background: RARITY_METAL[tier] }} />
                <span className="font-display text-sm font-extrabold leading-none tabular-nums text-white">{shape.rarity[tier]}</span>
              </span>
            ))}
          </span>
        </div>
      </div>
      {/* The tiers, for whoever cannot see the metals. */}
      {shape.total > 0 && (
        <p className="sr-only">
          {RARITY_ORDER.filter((tier) => shape.rarity[tier] > 0).map((tier) => `${shape.rarity[tier]} ${tier}`).join(', ')}.
        </p>
      )}
    </div>
  );
};

export default DeckShape;
