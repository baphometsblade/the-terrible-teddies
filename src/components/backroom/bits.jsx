import { useEffect, useState } from 'react';
import { Coins, Package } from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';

// The small parts every corner of the Back Room is built from.

/** A panel in the room: an icon, its name, and what is in it. */
export const Block = ({ icon: Icon, title, aside = null, children, className = '' }) => (
  <section className={`panel-glass rounded-2xl p-4 ${className}`}>
    <div className="flex min-h-8 items-center gap-2.5">
      {Icon && (
        <span aria-hidden="true" className="hidden h-8 w-8 shrink-0 place-items-center rounded-lg bg-night-950/60 ring-1 ring-inset ring-white/10 min-[360px]:grid">
          <Icon className="h-4 w-4 text-brass-300" strokeWidth={2.2} />
        </span>
      )}
      <h3 className="min-w-0 flex-1 font-display text-lg font-extrabold leading-tight text-white">{title}</h3>
      {aside}
    </div>
    {children}
  </section>
);

/** Every button in the room: 44px, and deaf to a held key. */
export const RoomButton = ({ children, brass = false, className = '', ...rest }) => (
  <button
    type="button"
    onKeyDown={ignoreKeyRepeat}
    className={`${brass ? 'btn-brass' : 'btn-glass'} inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 font-display text-sm font-bold leading-tight ${FOCUS_OUTLINE} ${className}`}
    {...rest}
  >
    {children}
  </button>
);

const PAYS = [
  { key: 'coins', Icon: Coins, tone: 'text-brass-300', one: 'coin', many: 'coins' },
  { key: 'packs', Icon: Package, tone: 'text-sky-300', one: 'card pack', many: 'card packs' },
];

/** What something pays, as chips. `dim` is for a payout already taken. */
export const Payout = ({ coins = 0, packs = 0, dim = false, className = '' }) => {
  const pays = { coins, packs };
  return (
    <span className={`inline-flex flex-wrap items-center gap-1.5 ${className}`}>
      {PAYS.filter(({ key }) => pays[key] > 0).map(({ key, Icon, tone, one, many }) => (
        <span
          key={key}
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 font-display text-sm font-bold tabular-nums ring-1 ring-inset ${
            dim ? 'bg-transparent text-plush-300 ring-white/5' : 'bg-night-950/60 text-white ring-white/10'}`}
        >
          <Icon aria-hidden="true" className={`h-4 w-4 ${dim ? 'text-plush-400' : tone}`} strokeWidth={2.2} />
          {pays[key].toLocaleString('en-US')}
          <span className="sr-only">{` ${pays[key] === 1 ? one : many}`}</span>
        </span>
      ))}
    </span>
  );
};

const FLOAT_MS = 1200;

/**
 * The last payout, rising beside the balances it has just gone into: the
 * board's floating number (.fx-float), which holds still with the Animations
 * switch and reduced motion. Decoration; the room says the same in words.
 * `paid.at` changes with every claim, so a second one replays it.
 */
export const PayoutFloat = ({ paid }) => {
  const [shown, setShown] = useState(null);
  useEffect(() => {
    if (!paid) return undefined;
    setShown(paid);
    const t = setTimeout(() => setShown(null), FLOAT_MS);
    return () => clearTimeout(t);
  }, [paid]);
  if (!shown) return null;
  const type = 'inline-flex items-center gap-2.5 whitespace-nowrap rounded-xl font-display text-lg font-extrabold tabular-nums max-sm:h-10 max-sm:px-3 sm:text-xl';
  const text = PAYS.filter(({ key }) => shown[key] > 0).map(({ key, Icon, tone }) => (
    <span key={key} className="inline-flex items-center gap-1">
      {`+${shown[key].toLocaleString('en-US')}`}
      <Icon className={`h-5 w-5 ${tone}`} strokeWidth={2.4} />
    </span>
  ));
  // A box as wide as the number, which .fx-float centres itself in. From sm it
  // has the room before the balances to itself. On a phone it lands on the end
  // of them, so there it has a chip of its own to be read on.
  return (
    <span key={shown.at} aria-hidden="true" className="pointer-events-none absolute right-0 top-0 z-20 sm:right-full sm:top-1 sm:mr-4">
      <span className={`invisible ${type}`}>{text}</span>
      <span data-payout-float="" className={`fx-float absolute left-1/2 top-1/2 text-white max-sm:bg-night-950 max-sm:ring-1 max-sm:ring-brass-300/60 ${type}`}>{text}</span>
    </span>
  );
};
