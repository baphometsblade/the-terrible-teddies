import { Award, Check, Lock, ScrollText } from 'lucide-react';
import { RARITY_METAL } from '@/lib/rarity';
import { LEVEL_TRACK, rowClaimed } from '@/lib/levelTrack';
import { PLAQUES, PLAQUE_DAILY_COINS } from '@/lib/plaques';
import { Block, Payout } from './bits';

const Screw = ({ className }) => (
  <span aria-hidden="true" className={`absolute h-1.5 w-1.5 rounded-full bg-[radial-gradient(circle_at_35%_30%,#fde68a,#78350f)] shadow-[0_0_0_1px_rgba(0,0,0,0.35)] ${className}`} />
);

/**
 * The plaques: brass once they are up, a pale patch on the wall until then.
 * `stacked` hangs them one under another from lg, for the narrow column.
 */
export const Plaques = ({ level, claimed, stacked = false }) => {
  const up = PLAQUES.filter((plaque) => claimed.includes(plaque.id)).length;
  return (
    <Block
      icon={Award}
      title="Plaques"
      aside={<span className="shrink-0 text-sm font-semibold tabular-nums text-plush-200">{`${up} of ${PLAQUES.length} up`}</span>}
    >
      <ul className={`mt-3 grid gap-2.5 sm:grid-cols-3 ${stacked ? 'lg:grid-cols-1' : ''}`}>
        {PLAQUES.map((plaque) => {
          const nailed = claimed.includes(plaque.id);
          const ready = level >= plaque.level && !nailed;
          return nailed ? (
            <li key={plaque.id} className="rounded-lg p-[2px] shadow-[0_10px_18px_-12px_rgba(0,0,0,0.9)]" style={{ background: RARITY_METAL.legendary }}>
              <div className="relative h-full rounded-[6px] bg-[linear-gradient(170deg,#fde68a,#fbbf24_60%,#f0ac2b)] px-5 py-3 text-center text-night-950">
                <Screw className="left-1.5 top-1.5" />
                <Screw className="right-1.5 top-1.5" />
                <Screw className="bottom-1.5 left-1.5" />
                <Screw className="bottom-1.5 right-1.5" />
                <p className="font-display text-lg font-extrabold leading-tight">{plaque.name}</p>
                <p className="mt-0.5 text-sm font-medium leading-snug">{plaque.line}</p>
                <p className="mt-1 text-xs font-semibold">{`+${PLAQUE_DAILY_COINS} coins on every daily`}</p>
              </div>
            </li>
          ) : (
            <li
              key={plaque.id}
              className={`rounded-lg border border-dashed border-white/20 bg-night-950/40 px-4 py-3 text-center ${
                stacked ? 'lg:flex lg:items-center lg:gap-3 lg:px-3 lg:py-2 lg:text-left' : ''}`}
            >
              <div className="min-w-0 flex-1">
                <p className="font-display text-base font-bold leading-tight text-plush-100">{plaque.name}</p>
                <p className="mt-0.5 text-sm leading-snug text-plush-200">{plaque.line}</p>
                <p className={`mt-1 text-xs font-semibold ${ready ? 'text-brass-200' : 'text-plush-200'}`}>
                  {ready ? 'Yours. It is on the bar, at the top.' : `Level ${plaque.level}. You are ${level}.`}
                </p>
              </div>
              <Payout coins={plaque.coins} className={`mt-1.5 ${stacked ? 'lg:mt-0' : ''}`} />
            </li>
          );
        })}
      </ul>
    </Block>
  );
};

/** The tab: what each level is worth, and which one is next. */
export const HouseTab = ({ level, claimed }) => {
  const next = LEVEL_TRACK.find((row) => row.level > level);
  return (
    <Block
      icon={ScrollText}
      title="The house tab"
      aside={next && <span className="shrink-0 text-sm font-semibold tabular-nums text-plush-200">{`Next at level ${next.level}`}</span>}
    >
      <ul className="mt-3 grid gap-x-3 gap-y-2 sm:grid-cols-2 lg:grid-cols-5">
        {LEVEL_TRACK.map((row) => {
          const taken = rowClaimed(claimed, row);
          const reached = level >= row.level;
          const here = row === next;
          return (
            <li
              key={row.level}
              className={`flex flex-col items-stretch rounded-xl px-3 py-2.5 ring-1 ring-inset ${
                here ? 'bg-brass-400/[0.08] ring-brass-300/45' : 'bg-night-950/40 ring-white/[0.07]'}`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <p className={`font-display text-[15px] font-extrabold tabular-nums ${reached || here ? 'text-white' : 'text-plush-200'}`}>
                  {`Level ${row.level}`}
                </p>
                {taken && (
                  <p className="inline-flex items-center gap-1 text-xs font-semibold text-plush-200">
                    <Check aria-hidden="true" className="h-3.5 w-3.5 self-center text-emerald-300" strokeWidth={3} />
                    Taken
                  </p>
                )}
                {reached && !taken && <p className="text-xs font-semibold text-brass-200">On the bar</p>}
                {here && <p className="text-xs font-semibold text-brass-200">Next</p>}
              </div>
              <p className="mb-2 mt-1 text-sm leading-snug text-plush-200">{row.line}</p>
              <Payout coins={row.coins} packs={row.packs} dim={taken} className="mt-auto" />
            </li>
          );
        })}
      </ul>
    </Block>
  );
};

/** What the room still keeps from a new face. Gone once nothing is. */
export const StillLocked = ({ unlocks }) => {
  const shut = unlocks.filter((row) => !row.open);
  if (shut.length === 0) return null;
  return (
    <Block icon={Lock} title="Still locked">
      <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {shut.map((row) => (
          <li key={row.id} className="rounded-xl bg-night-950/40 px-3 py-2.5 ring-1 ring-inset ring-white/[0.07]">
            <p className="font-display text-[15px] font-bold leading-tight text-white">{row.name}</p>
            <p className="mt-0.5 text-sm text-plush-200">{`${row.need}.`}</p>
          </li>
        ))}
      </ul>
    </Block>
  );
};
