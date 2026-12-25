import { motion } from 'framer-motion';
import { Swords } from 'lucide-react';
import { tierAt } from '@/lib/social/ladder';
import TeddyCard, { CardBack } from '../TeddyCard';
import { REVEAL } from './pubLines';

/** Two seconds of who sat down, before the cards. The clock is already running. */
export default function PubReveal({ view, face }) {
  const rated = Number.isFinite(view.opponentRating) ? view.opponentRating : null;
  return (
    <section aria-labelledby="pub-reveal-title" className="mx-auto mt-5 w-full max-w-xl" data-pub-reveal="">
      <div className="felt-table felt-print relative overflow-hidden rounded-2xl px-4 py-6 text-center sm:py-8">
        <div aria-hidden="true" className="relative mx-auto flex items-center justify-center gap-5 sm:gap-10">
          <motion.div initial={{ x: -60, opacity: 0, rotate: -14 }} animate={{ x: 0, opacity: 1, rotate: -5 }} transition={{ duration: 0.4 }}>
            <div style={{ zoom: 1.15 }}>{face ? <TeddyCard teddy={face} lift={false} artLoading="eager" /> : <CardBack />}</div>
          </motion.div>
          <Swords className="h-9 w-9 shrink-0 text-brass-300 drop-shadow-[0_2px_6px_rgba(0,0,0,0.8)]" strokeWidth={2} />
          <motion.div initial={{ x: 60, opacity: 0, rotate: 14 }} animate={{ x: 0, opacity: 1, rotate: 5 }} transition={{ duration: 0.4, delay: 0.12 }}>
            <div style={{ zoom: 1.15 }}><CardBack look="house-back" /></div>
          </motion.div>
        </div>
        <p className="label-caps mt-6 text-brass-200">{REVEAL.title}</p>
        <h2 id="pub-reveal-title" tabIndex={-1} data-pub-focus="" className="mt-1 break-words font-display text-3xl font-extrabold text-white focus:outline-none sm:text-4xl">
          {view.opponent?.name}
        </h2>
        {rated !== null && (
          <p className="mt-1 text-sm font-semibold text-plush-100">{`${tierAt(rated).name}, ${rated}`}</p>
        )}
        <p className="mt-2 text-sm text-plush-100">{REVEAL.aside}</p>
      </div>
    </section>
  );
}
