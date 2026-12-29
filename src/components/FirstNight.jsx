import { Check } from 'lucide-react';
import { useGameStore } from '@/stores/gameStore';
import { FIRST_NIGHT_COPY, firstNightSteps } from '@/lib/firstNight';
import { FOCUS_OUTLINE } from '@/lib/focus';

// The menu's crib sheet after the tutorial, straight under Battle, where a new
// player is looking: the Tonight strip has the same place once this is done
// (MainMenu draws one or the other). Each undone step is a control; a
// finished one is only a tick, because there is nothing left to press.
const FirstNight = ({ onFight, onStool, onPacks }) => {
  const tutorialCompleted = useGameStore((s) => s.tutorialCompleted);
  const totalBattles = useGameStore((s) => s.totalBattles);
  const packOpens = useGameStore((s) => s.packOpens);
  const level = useGameStore((s) => s.level);
  const lastLoginDate = useGameStore((s) => s.lastLoginDate);
  const coins = useGameStore((s) => s.coins);
  const cardPacks = useGameStore((s) => s.cardPacks);
  const premiumPacks = useGameStore((s) => s.premiumPacks);
  const legendaryPacks = useGameStore((s) => s.legendaryPacks);
  const steps = firstNightSteps({
    tutorialCompleted, totalBattles, packOpens, level, lastLoginDate, coins, cardPacks, premiumPacks, legendaryPacks,
  });
  if (!steps) return null;
  const go = { fight: onFight, stool: onStool, pack: onPacks };
  return (
    <section
      aria-label="First night"
      data-first-night=""
      className="relative z-10 mx-auto mt-4 w-full max-w-6xl rounded-2xl panel-glass px-4 py-3"
    >
      <h2 className="font-display text-lg font-extrabold leading-tight text-white">{FIRST_NIGHT_COPY.title}</h2>
      <p className="mt-0.5 text-sm text-plush-300">{FIRST_NIGHT_COPY.line}</p>
      <ul className="mt-3 grid gap-2 md:grid-cols-3">
        {steps.map((step) => (
          <li key={step.id} data-first-step={step.id} data-done={step.done ? 'yes' : 'no'}>
            {step.done ? (
              <p className="flex h-full min-h-11 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-plush-200 ring-1 ring-white/10">
                <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-emerald-300" strokeWidth={3} />
                {step.doneLabel}
              </p>
            ) : (
              <button
                type="button"
                onClick={() => go[step.id]?.()}
                className={`btn-glass h-full min-h-11 w-full rounded-xl px-3 py-2 text-left ${FOCUS_OUTLINE}`}
              >
                <span className="block font-display text-sm font-bold leading-tight">{step.label}</span>
                <span className="mt-0.5 block text-xs font-semibold leading-snug text-plush-300">{step.note}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};

export default FirstNight;
