import { Zap } from 'lucide-react';

// The turn's energy, poured: one shot glass for each point the turn gave, full
// while it is unspent. `cost` is what the card in the player's hand would drink,
// and those glasses are the ones that light. The figure beside them is what is
// read out, so the glasses themselves say nothing to a screen reader.
const Glass = ({ full, due }) => (
  <svg viewBox="0 0 16 20" className="shot-glass" data-full={full || undefined} data-due={due || undefined}>
    <path className="shot-pour" d="M2.9 6.2h10.2l-1 10.3a1.2 1.2 0 0 1-1.2 1H5.1a1.2 1.2 0 0 1-1.2-1z" />
    <path className="shot-shine" d="M4.4 7.4h1.5l.5 8.4H5.2z" />
    <path className="shot-rim" d="M1.6 1.5h12.8l-1.5 15.6a1.7 1.7 0 0 1-1.7 1.5H4.8a1.7 1.7 0 0 1-1.7-1.5z" />
  </svg>
);

const EnergyRow = ({ energy, max, cost = 0, hidden = '' }) => {
  const glasses = Math.max(max, energy);
  const due = cost > 0 && cost <= energy ? cost : 0;
  return (
    <div className={`flex shrink-0 flex-col items-end gap-1 sm:flex-row-reverse sm:items-center sm:gap-2.5 ${hidden}`}>
      <div className="flex items-center gap-1.5">
        <span className="energy-coin" aria-hidden="true">
          <Zap className="h-3.5 w-3.5 text-night-950" fill="currentColor" />
        </span>
        {/* Current over the turn's maximum, as Hearthstone's crystals
            read: "2/4" says both what is left and what the turn gave. */}
        <span className="font-display text-xl font-extrabold leading-none text-white tabular-nums" aria-hidden="true" data-energy="">
          {energy}<span className="text-sm font-bold text-plush-300">/{max}</span>
        </span>
        <span className="sr-only">{energy} of {max} energy</span>
      </div>
      <div className="flex items-end gap-px sm:gap-[3px]" aria-hidden="true" data-energy-glasses="">
        {Array.from({ length: glasses }, (_, i) => (
          <Glass key={i} full={i < energy} due={i < energy && i >= energy - due} />
        ))}
      </div>
    </div>
  );
};

export default EnergyRow;
