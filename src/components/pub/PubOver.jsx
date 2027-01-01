import { useEffect } from 'react';
import { motion } from 'framer-motion';
import { Armchair, Clapperboard, Receipt } from 'lucide-react';
import { spokenBarLog } from '@/lib/barService';
import { mvpLine } from '@/lib/matchNight';
import { slipUrl } from '@/lib/social/client';
import { tierAt } from '@/lib/social/ladder';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { FOCUS_OUTLINE } from '@/lib/focus';
import TeddyCard from '../TeddyCard';
import { BTN } from './pubKit';
import { OVER, reasonLine } from './pubLines';
import { bestBear } from './pubTable';

const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');

const Tally = ({ label, value, tone = 'text-white' }) => (
  <div className="min-w-0 rounded-xl bg-night-950/70 px-3 py-2.5 ring-1 ring-white/10">
    <dt className="text-xs font-semibold text-plush-200">{label}</dt>
    <dd className={`font-display text-2xl font-extrabold leading-tight tabular-nums ${tone}`}>{value}</dd>
  </div>
);

/**
 * How it ended. The ladder figure is the server's settlement for this seat,
 * and is left out when the match was not settled. The rating under it is asked
 * for again afterwards, never added up here.
 */
export default function PubOver({ view, paid, rating, notice, onAgain, onLeave, onReplay, againLabel }) {
  const won = !!view.youWon;
  const card = bestBear(view.mvp);
  const settled = view.yourDelta !== null && view.yourDelta !== undefined;
  const slip = slipUrl(view.matchId);

  // The confetti arrives with its own chunk, and only for a winner.
  useEffect(() => {
    if (!won) return;
    import('@/lib/celebrate')
      .then(({ celebrate }) => celebrate({ particleCount: 110, spread: 75, origin: { y: 0.35 } }))
      .catch(() => {});
  }, [won]);

  return (
    <motion.section
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      aria-labelledby="pub-over-title"
      data-pub-over={won ? 'won' : 'lost'}
      className={`mx-auto mt-5 grid w-full gap-4 ${card ? 'max-w-3xl md:grid-cols-[minmax(0,1fr)_15rem] md:items-start' : 'max-w-xl'}`}
    >
      <div className={`panel-glass relative min-w-0 rounded-2xl p-5 sm:p-6 ${won ? 'trim-brass' : ''}`}>
        <h2 id="pub-over-title" tabIndex={-1} data-pub-focus="" className={`font-display text-3xl font-extrabold leading-tight focus:outline-none sm:text-4xl ${won ? 'text-brass-200' : 'text-white'}`}>
          {won ? OVER.won : OVER.lost}
        </h2>
        <p className="mt-1.5 text-plush-100">{reasonLine(view.reason, won)}</p>

        <dl className="mt-4 grid grid-cols-3 gap-2">
          {settled && (
            <Tally
              label="Ladder"
              value={signed(view.yourDelta)}
              tone={view.yourDelta > 0 ? 'text-emerald-300' : view.yourDelta < 0 ? 'text-red-300' : 'text-white'}
            />
          )}
          {paid && <Tally label="Coins" value={signed(paid.coinsGain)} tone="text-brass-200" />}
          {paid && <Tally label="XP" value={signed(paid.xpGain)} tone="text-brass-200" />}
        </dl>
        {settled && rating !== null && (
          <p data-pub-rating="" className="mt-2 text-sm text-plush-100">
            {'You stand at '}
            <span className="font-bold tabular-nums text-white">{rating}</span>
            {`, ${tierAt(rating).name}.`}
          </p>
        )}

        {!card && <p className="mt-2 text-sm text-plush-100">{mvpLine(view.mvp)}</p>}

        <h3 className="label-caps mt-5 text-plush-300">How it went</h3>
        <ol className="mt-2 space-y-1 text-sm leading-snug text-plush-200">
          {(view.log || []).slice(-6).map((line, index) => <li key={`${index}-${line}`}>{spokenBarLog(line)}</li>)}
        </ol>

        <p role="status" className={notice ? 'mt-3 text-sm font-semibold text-orange-200' : 'sr-only'}>{notice}</p>
        <div className="mt-5 grid grid-cols-1 gap-2.5 min-[360px]:grid-cols-2">
          <button type="button" onClick={onLeave} className={`${BTN} btn-brass px-2 min-[360px]:col-span-2 sm:col-span-1`}>{OVER.back}</button>
          <button type="button" onKeyDown={ignoreKeyRepeat} onClick={onAgain} className={`${BTN} btn-glass px-2 min-[360px]:col-span-2 sm:col-span-1`}>
            <Armchair aria-hidden="true" className="h-5 w-5" strokeWidth={2.2} />
            {againLabel || OVER.again}
          </button>
          {view.matchId && (
            <button type="button" onClick={onReplay} className={`${BTN} btn-glass text-sm`}>
              <Clapperboard aria-hidden="true" className="h-4 w-4" strokeWidth={2.2} />
              {OVER.replay}
            </button>
          )}
          {slip && (
            <a href={slip} className={`${BTN} btn-glass text-sm ${FOCUS_OUTLINE}`}>
              <Receipt aria-hidden="true" className="h-4 w-4" strokeWidth={2.2} />
              {OVER.slip}
            </a>
          )}
        </div>
      </div>

      {card && <figure className="felt-table felt-print relative flex flex-row items-center gap-4 overflow-hidden rounded-2xl p-4 md:flex-col md:py-6 md:text-center">
        <div aria-hidden="true" className="shrink-0 -rotate-2 md:[zoom:1.55]">
          <TeddyCard teddy={card} lift={false} artVariant="responsive" artLoading="eager" />
        </div>
        <figcaption className="min-w-0 text-sm font-semibold leading-snug text-plush-100">{mvpLine(view.mvp)}</figcaption>
      </figure>}
    </motion.section>
  );
}
