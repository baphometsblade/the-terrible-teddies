import { Bath, BedDouble, Beer, Dices, GlassWater, Lightbulb, Pill } from 'lucide-react';

const ICONS = { beer: Beer, light: Lightbulb, glass: GlassWater, dice: Dices, bath: Bath, bed: BedDouble, pill: Pill };

// The figure again, as something to count: the usual amount in bone, what
// tonight does to it in the night's ink. Drawn, never announced, because the
// sentence beside it says the same numbers.
const Meter = ({ meter }) => {
  if (!meter) return null;
  if (meter.kind === 'pips') {
    return (
      <span className="flex gap-1.5">
        {Array.from({ length: meter.tonight }, (_, i) => (
          <span
            key={i}
            className={`h-2.5 w-2.5 rounded-full ${i < meter.usual ? 'bg-plush-300' : 'bg-[color:var(--bill-ink)] ring-2 ring-[color:var(--bill-ink)] ring-offset-2 ring-offset-night-900'}`}
          />
        ))}
      </span>
    );
  }
  if (meter.kind === 'turns') {
    return (
      <span className="flex h-6 items-end gap-1">
        {Array.from({ length: meter.count }, (_, i) => {
          const over = i + 1 - meter.from;
          return (
            <span
              key={i}
              className={`w-2 rounded-sm ${over < 0 ? 'bg-plush-700' : 'bg-[color:var(--bill-ink)]'}`}
              style={{ height: over < 0 ? 5 : 9 + over * 3.5 }}
            />
          );
        })}
      </span>
    );
  }
  return (
    <span className="relative block h-2.5 w-full max-w-[15rem] overflow-hidden rounded-full bg-night-950 ring-1 ring-inset ring-[color:var(--bill-ink)]">
      <span
        className="absolute inset-y-0 left-0 rounded-full bg-[color:var(--bill-ink)]"
        style={{ width: `${(meter.tonight / meter.usual) * 100}%` }}
      />
    </span>
  );
};

/**
 * Tonight's rule: a figure to read from the doorway, the rule itself in the
 * words the fight is dealt by, and what it does to the player's turn.
 */
const RuleGlance = ({ rules, glance, icon }) => {
  const Icon = ICONS[icon];
  return (
    <section className="relative overflow-hidden rounded-xl bg-night-900 p-3 ring-1 ring-inset ring-white/10 sm:p-4">
      <Icon aria-hidden="true" className="absolute -right-3 -top-3 h-20 w-20 rotate-12 text-[color:var(--bill-ink)] opacity-[0.13]" strokeWidth={1.6} />
      <h3 className="label-caps text-plush-300">Tonight&apos;s rule</h3>
      <div className="mt-1.5 flex items-start gap-3 min-[360px]:items-center sm:gap-4">
        <p aria-hidden="true" className={`flex w-[4.25rem] shrink-0 flex-col items-center text-center ${glance.unitFirst ? 'flex-col-reverse' : ''}`}>
          <span className="font-display text-[2.75rem] font-extrabold leading-[0.9] tabular-nums text-[color:var(--bill-ink)]">{glance.figure}</span>
          <span className="font-display text-sm font-bold leading-tight text-plush-200">{glance.unit}</span>
        </p>
        <div className="min-w-0 flex-1">
          <p data-daily-rules="" className="text-sm font-semibold leading-snug text-white">{rules}</p>
          <p data-rule-line="" className="mt-1 text-[13px] leading-snug text-plush-200">{glance.line}</p>
          <span aria-hidden="true" className="mt-2 block"><Meter meter={glance.meter} /></span>
        </div>
      </div>
    </section>
  );
};

export default RuleGlance;
