import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Clock3, Ghost, Radar } from 'lucide-react';
import TeddyCard, { CardBack } from '../TeddyCard';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { GHOST_OFFER_MS, ratingWindow } from '@/lib/pvp/timing';
import { BTN, useWaited } from './pubKit';
import { QUEUE_WAIT, SEARCH_LINES, SEARCH_TITLE, waitWords, waitingWords } from './pubLines';

const LINE_MS = 5000;

const Fact = ({ icon: Icon, children, ...rest }) => (
  <span className="inline-flex items-center gap-1.5 rounded-full bg-night-950/80 px-3 py-1.5 text-sm font-semibold tabular-nums text-plush-100 ring-1 ring-white/10" {...rest}>
    <Icon aria-hidden="true" className="h-4 w-4 text-brass-300" strokeWidth={2.2} />
    {children}
  </span>
);

/**
 * Waiting for a rival. Your best bear has a stool, and the one beside it keeps
 * changing hands while the bar looks. The clock and the window are the queue's
 * own: how long this seat has waited, and how far from your rating it looks now.
 */
export default function PubSearching({ rating, since, offerGhost, waiting, face, busy, notice, onGhost, onLeave }) {
  const [turn, setTurn] = useState(() => Math.floor(Math.random() * SEARCH_LINES.length));
  useEffect(() => {
    const timer = setInterval(() => setTurn((n) => n + 1), LINE_MS);
    return () => clearInterval(timer);
  }, []);
  const waited = useWaited(since);
  const near = ratingWindow(waited);
  // The server offers the ghost from its own clock. The local wait can pass
  // twenty seconds a few seconds before the next look, and the "soon" line
  // used to vanish with nothing in its place.
  const ghost = offerGhost || waited >= GHOST_OFFER_MS;
  return (
    <section aria-labelledby="pub-search-title" className="panel-glass mx-auto mt-5 w-full max-w-xl rounded-2xl p-4 text-center sm:p-6" data-pub-search="">
      <h2 id="pub-search-title" tabIndex={-1} data-pub-focus="" className="font-display text-2xl font-extrabold text-white focus:outline-none sm:text-3xl">
        {SEARCH_TITLE}
      </h2>
      <div aria-hidden="true" className="felt-table felt-print relative mt-4 flex h-52 items-center justify-center gap-6 overflow-hidden rounded-xl sm:h-60 sm:gap-12">
        <div className="-rotate-3" style={{ zoom: 1.15 }}>
          {face ? <TeddyCard teddy={face} lift={false} artLoading="eager" /> : <CardBack />}
        </div>
        <div className="relative h-[166px] w-[110px]">
          <span className="absolute inset-0 rounded-xl border-2 border-dashed border-brass-300/45" />
          <AnimatePresence initial={false}>
            <motion.div
              key={turn}
              initial={{ opacity: 0, x: 46, rotate: 14 }}
              animate={{ opacity: 1, x: 0, rotate: 3 }}
              exit={{ opacity: 0, y: 60, rotate: 20 }}
              transition={{ duration: 0.45 }}
              className="absolute inset-0"
            >
              <div style={{ zoom: 1.15 }}><CardBack look="house-back" /></div>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
      <p aria-hidden="true" data-pub-search-line="" className="mt-4 flex min-h-[2.75rem] items-center justify-center text-sm italic text-plush-200">
        {SEARCH_LINES[turn % SEARCH_LINES.length]}
      </p>
      <div className="mt-1 flex flex-wrap justify-center gap-2">
        <Fact icon={Clock3} data-pub-wait="">
          <span className="sr-only">Waited </span>
          {waitWords(waited)}
        </Fact>
        <Fact icon={Radar} data-pub-window="">
          {rating ? `Within ${near} of ${rating}` : `Within ${near} of your rating`}
        </Fact>
        {waiting != null && (
          <Fact icon={Radar} data-pub-waiting="">
            {waitingWords(waiting)}
          </Fact>
        )}
      </div>
      <p className="mt-3 text-[13px] text-plush-200">{QUEUE_WAIT.wider}</p>
      <p role="status" className={notice ? 'mt-3 text-sm font-semibold text-orange-200' : 'sr-only'}>{notice}</p>
      <div className="mt-4 flex flex-col gap-2.5">
        {ghost && (
          <>
            <p role="status" className="text-[13px] text-plush-100">{QUEUE_WAIT.ghost}</p>
            <button type="button" onKeyDown={ignoreKeyRepeat} onClick={busy ? undefined : onGhost} className={`${BTN} btn-brass w-full`}>
              <Ghost aria-hidden="true" className="h-5 w-5" strokeWidth={2.2} />
              Nobody human. Fight a ghost.
            </button>
          </>
        )}
        {!ghost && waited < GHOST_OFFER_MS && (
          <p className="text-[13px] text-plush-300">{QUEUE_WAIT.soon}</p>
        )}
        <button type="button" onKeyDown={ignoreKeyRepeat} onClick={onLeave} className={`${BTN} btn-glass w-full`}>
          Leave the queue
        </button>
      </div>
    </section>
  );
}
