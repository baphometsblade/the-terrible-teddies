import { motion } from 'framer-motion';
import { ArtOrEmoji } from '@/components/TeddyCard';
import { billingLine, undercardLine } from '@/lib/nightlyPoster';

// Three portraits cut on the slant and set edge to edge, the lead's the widest
// and in front. Percentages of the band, so the cut keeps its angle at any
// width. Fewer bears than three (a crew whose pictures are away) share the
// band out between them.
const CUTS = {
  1: ['polygon(0 0, 100% 0, 100% 100%, 0 100%)'],
  2: [
    'polygon(0 0, 100% 0, 88% 100%, 0 100%)',
    'polygon(12% 0, 100% 0, 100% 100%, 0 100%)',
  ],
  3: [
    'polygon(0 0, 100% 0, 78% 100%, 0 100%)',
    'polygon(16% 0, 100% 0, 84% 100%, 0 100%)',
    'polygon(22% 0, 100% 0, 100% 100%, 0 100%)',
  ],
};
const PLACES = {
  1: [{ left: '0%', width: '100%' }],
  2: [{ left: '0%', width: '56%' }, { left: '45%', width: '55%' }],
  3: [
    { left: '0%', width: '35%' },
    { left: '28.4%', width: '43.2%' },
    { left: '65%', width: '35%' },
  ],
};

const Portraits = ({ lead, under, spent }) => {
  const row = under.length > 1 ? [under[0], lead, under[1]] : [lead, ...under];
  const bears = row.filter(Boolean);
  return (
    <div aria-hidden="true" className={`absolute inset-0 ${spent ? 'grayscale-[0.75]' : ''}`}>
      {bears.map((card, i) => (
        <motion.div
          key={card.id}
          data-poster-bear={card.id}
          className="absolute inset-y-0 grid place-items-center bg-night-950"
          style={{ ...PLACES[bears.length][i], clipPath: CUTS[bears.length][i] }}
          initial={{ opacity: 0, y: card === lead ? 18 : -18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, delay: card === lead ? 0.08 : 0, ease: 'easeOut' }}
        >
          <ArtOrEmoji
            teddy={card}
            variant="responsive"
            sizes="(min-width: 768px) 240px, 45vw"
            loading="eager"
            emojiClassName="text-5xl"
            imgClassName="absolute inset-0 h-full w-full object-cover object-[50%_30%]"
          />
        </motion.div>
      ))}
    </div>
  );
};

/**
 * The bill itself: who is across the felt, in their own card art, over the
 * night's name on the night's paper. `stamp` is the night's own, or the result
 * once it is sat, and then the art has gone the colour of last week's poster.
 */
const Poster = ({ fight, look, bill, stamp, sat }) => (
  <div
    data-poster=""
    className="relative flex flex-col overflow-hidden md:rounded-l-2xl"
    style={{ background: look.ground }}
  >
    {/* Beside the briefing the art takes whatever height the words leave it,
        except on a phone held sideways, where it would push the night's own
        name off the screen (as the full band would above the briefing, on one
        too narrow for the two columns). */}
    <div className="relative h-[7.75rem] shrink-0 min-[360px]:h-40 sm:h-56 [@media(max-width:767.98px)_and_(max-height:480px)]:h-20 md:h-auto md:min-h-[18rem] md:flex-1 [@media(max-height:560px)]:md:h-36 [@media(max-height:560px)]:md:min-h-0 [@media(max-height:560px)]:md:flex-none">
      <Portraits lead={bill.lead} under={bill.under} spent={Boolean(sat)} />
      <div
        aria-hidden="true"
        className="absolute inset-x-0 bottom-0 h-2/5"
        style={{ background: `linear-gradient(0deg, ${look.ground} 4%, transparent)` }}
      />
      <motion.p
        key={stamp}
        data-nightly-stamp=""
        className="absolute bottom-3 right-3 rounded-md border-[3px] border-double bg-night-950/85 px-2.5 py-0.5 font-display text-lg font-extrabold uppercase leading-snug tracking-wide sm:text-xl"
        style={{ color: look.ink, borderColor: look.ink }}
        initial={{ opacity: 0, scale: 1.7, rotate: -14 }}
        animate={{ opacity: 1, scale: 1, rotate: -6 }}
        transition={{ duration: 0.22, delay: 0.3, ease: 'easeIn' }}
      >
        {stamp}
      </motion.p>
    </div>
    <div
      className="relative px-4 pb-3 pt-1 sm:px-5 md:pb-5"
      style={{
        backgroundImage: `repeating-conic-gradient(from 0deg at 50% 0%, ${look.ray} 0deg 7deg, transparent 7deg 14deg)`,
      }}
    >
      <p data-nightly-heading="" className="label-caps whitespace-nowrap" style={{ color: look.ink }}>{look.heading}</p>
      <h2 className="font-display text-[1.9rem] font-extrabold leading-[1.02] text-white sm:text-4xl md:text-[2.6rem]">
        {fight.modifier.name}
      </h2>
      <p className="mt-1 text-[13px] leading-snug text-plush-100 sm:text-sm">{fight.modifier.flavour}</p>
      <div className="mt-2 border-t border-dashed border-white/30 pt-2">
        <p className="font-display text-[15px] font-bold leading-tight text-white md:text-lg">Across the felt: {fight.crew.name}.</p>
        <p data-nightly-bill="" className="mt-0.5 text-[13px] leading-snug text-plush-100">{billingLine(bill)}</p>
        {bill.rest.length > 0 && (
          <p className="mt-1 hidden text-xs leading-snug text-plush-200 md:block">{undercardLine(bill)}</p>
        )}
      </div>
    </div>
  </div>
);

export default Poster;
