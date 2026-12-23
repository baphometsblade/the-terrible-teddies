import { Heart, Layers, Megaphone, WifiOff, Zap } from 'lucide-react';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { MOMENTUM_MAX, playerEnergyForTurn } from '@/components/GameBoard/turn';
import { Floats } from './PubCard';
import { CardBack } from '../TeddyCard';

const share = (value, max) => `${Math.max(0, Math.min(100, ((Number(value) || 0) / (max || 1)) * 100))}%`;

const Health = ({ health, max, foe, floats }) => (
  <div className="relative flex min-w-0 flex-1 items-center gap-2">
    <Heart aria-hidden="true" className={`h-4 w-4 shrink-0 ${foe ? 'text-red-300' : 'text-brass-300'}`} fill="currentColor" strokeWidth={0} />
    <div aria-hidden="true" className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-black/60 ring-1 ring-white/15">
      <div
        className={`h-full origin-left rounded-full transition-transform duration-300 ${foe ? 'bg-gradient-to-b from-red-400 to-red-700' : 'bg-gradient-to-b from-brass-300 to-brass-600'}`}
        style={{ width: '100%', transform: `scaleX(${parseFloat(share(health, max)) / 100})` }}
      />
    </div>
    <span className="shrink-0 font-display text-sm font-extrabold tabular-nums text-white">
      <span className="sr-only">Health </span>
      {health}
      <span className="font-bold text-plush-300">/{max}</span>
    </span>
    <Floats rows={floats} size={24} />
  </div>
);

/** Their end of the table: who, how much is left of them, and how many cards they hold. */
export function FoeRail({ foe, away, lit, floats, said }) {
  return (
    <div
      data-pub-foe=""
      className={`hud-opponent relative flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-3 py-1.5 sm:gap-4 ${lit ? 'shadow-[0_0_0_3px_#f87171,0_0_22px_5px_rgba(239,68,68,0.5)]' : ''}`}
    >
      <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-4">
        <h2 tabIndex={-1} data-pub-focus="" className="truncate focus:outline-none font-display text-[15px] font-extrabold leading-tight text-white sm:max-w-[40%] sm:text-lg">
          {foe?.name || 'A rival'}
        </h2>
        <Health health={foe?.health ?? 0} max={foe?.maxHealth ?? 0} foe floats={floats} />
      </div>
      {away && <WifiOff aria-hidden="true" className="h-5 w-5 shrink-0 text-orange-200" strokeWidth={2.2} />}
      <div className="flex shrink-0 items-center gap-1.5">
        <span aria-hidden="true" className="flex -space-x-2.5 max-[359px]:hidden sm:-space-x-2">
          {Array.from({ length: Math.min(3, foe?.handCount || 0) }, (_, i) => (
            <CardBack key={i} mini className="h-8 w-[22px]" look="house-back" />
          ))}
        </span>
        <Layers aria-hidden="true" className="hidden h-4 w-4 text-plush-200 max-[359px]:block" strokeWidth={2.2} />
        <span className="font-display text-sm font-extrabold tabular-nums text-white">
          {foe?.handCount ?? 0}
          <span className="sr-only"> cards in hand</span>
        </span>
      </div>
      {said && (
        <p
          data-pub-said="foe"
          className="pointer-events-none absolute left-2 top-[calc(100%+6px)] z-30 max-w-[17rem] rounded-2xl rounded-tl-sm bg-plush-100 px-3 py-2 text-sm font-semibold leading-snug text-night-950 shadow-lg shadow-black/50"
        >
          {said}
        </p>
      )}
    </div>
  );
}

/** Your end: health, energy, and the momentum that pays for a Rally. */
export function SelfRail({ view, yours, moves, onRally, floats, said }) {
  const self = view.self || {};
  const energyMax = playerEnergyForTurn(Math.max(1, view.turnNumber || 1), { rule: view.rules });
  const momentum = Math.min(MOMENTUM_MAX, self.momentum || 0);
  return (
    <div className="hud-player relative flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl py-1 pl-3 pr-1 sm:gap-4">
      <Health health={self.health ?? 0} max={self.maxHealth ?? 0} floats={floats} />
      <div className="flex shrink-0 items-center gap-1" title="Energy">
        <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-full bg-gradient-to-b from-brass-200 to-brass-500 text-night-950">
          <Zap className="h-3.5 w-3.5" fill="currentColor" strokeWidth={0} />
        </span>
        <span className="font-display text-sm font-extrabold tabular-nums text-white">
          <span className="sr-only">Energy </span>
          {self.energy ?? 0}
          {yours && view.phase === 'main' && <span className="font-bold text-plush-300">/{Math.max(energyMax, self.energy || 0)}</span>}
        </span>
      </div>
      <button
        type="button"
        onClick={moves.rally ? onRally : undefined}
        onKeyDown={ignoreKeyRepeat}
        aria-disabled={!moves.rally}
        aria-describedby="pub-rally-words"
        className={`relative inline-flex h-11 min-w-[5.5rem] shrink-0 flex-col items-center justify-center gap-1 rounded-xl px-2 font-display text-sm font-bold leading-none ${FOCUS_OUTLINE} ${moves.rally ? 'btn-brass' : 'btn-glass cursor-default text-plush-200'}`}
      >
        <span className="inline-flex items-center gap-1">
          <Megaphone aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2.4} />
          Rally
        </span>
        <span aria-hidden="true" className="flex gap-[2px]">
          {Array.from({ length: MOMENTUM_MAX }, (_, i) => (
            <span
              key={i}
              className={`h-1.5 w-[5px] rounded-[1.5px] ${i < momentum ? (moves.rally ? 'bg-night-950' : 'bg-brass-300') : 'bg-black/50 ring-1 ring-inset ring-white/15'}`}
            />
          ))}
        </span>
      </button>
      <span id="pub-rally-words" className="sr-only">
        {`Momentum ${momentum} of ${MOMENTUM_MAX}. A full bar gives every bear you have out one more attack and all its health back.`}
      </span>
      {said && (
        <p
          data-pub-said="self"
          className="pointer-events-none absolute bottom-[calc(100%+6px)] left-2 z-30 max-w-[17rem] rounded-2xl rounded-bl-sm bg-brass-200 px-3 py-2 text-sm font-semibold leading-snug text-night-950 shadow-lg shadow-black/50"
        >
          {said}
        </p>
      )}
    </div>
  );
}
