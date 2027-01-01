import { useContext, useState } from 'react';
import { motion } from 'framer-motion';
import { Heart } from 'lucide-react';
import BearMark from '@/components/ui/BearMark';
import { Progress, fillPercent } from '@/components/ui/progress';
import { cardArtSources, ART_WIDTHS } from '@/lib/preloadArt';
import { canPose } from '@/lib/heroPortrait';
import { Burst, FxContext, FloatNumber, landsLate, latestHit, shakeClass } from './fx';

// A hero's face: the middle of a painted card, an eighth of the way down
// (heroPortrait.js lists which paintings have a face there). The teddy under it
// shows until the picture lands, and for good if it never does.
// What is asked for is the picture as drawn, which is wider than the face.
const SIZES = '(min-width: 1024px) 104px, (min-width: 640px) 75px, 62px';
export const HeroFace = ({ id }) => {
  const [failed, setFailed] = useState(null);
  const art = canPose(id) && failed !== id ? cardArtSources(id) : null;
  const set = (format) => `${art.thumb[format]} ${ART_WIDTHS.thumb}w, ${art.mid[format]} ${ART_WIDTHS.mid}w`;
  return (
    <span className="hero-face">
      <span className="absolute inset-0 grid place-items-center text-brass-200/80" aria-hidden="true">
        <BearMark className="h-6 w-6" />
      </span>
      {art && (
        <picture>
          <source type="image/avif" srcSet={set('avif')} sizes={SIZES} />
          <img
            src={art.thumb.webp}
            srcSet={set('webp')}
            sizes={SIZES}
            alt=""
            draggable="false"
            decoding="async"
            onError={() => setFailed(id)}
          />
        </picture>
      )}
    </span>
  );
};

// One side of the fight: whose it is, how much of them is left, and their face.
// The face takes this side's blows. It shakes and flashes when it is hit, and
// the number comes off it. The numbers sit outside the shaking element: a
// transform makes a stacking context, which would trap them for the shake.
//
// `name` and `meta` share the first line, `chip` is an optional third one (a
// practice hand, a Nightly's rule). Everything the bar shows is said by the
// figure beside it and by the progress bar's own label.
const HeroPlate = ({ side, face, avatar, hp, max, low, label, name, meta, chip, hidden = '' }) => {
  const all = useContext(FxContext);
  const events = all.filter((e) => e.face === side);
  const hit = latestHit(events);
  const numbers = events.filter((e) => e.text);
  const foe = side === 'opponent';
  // Chuck's rail is the top edge of the screen, so his numbers stack sideways;
  // the player's stands in the corner by the left edge, so theirs go up.
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5 lg:max-w-[27rem] lg:gap-3.5">
      <div className={`relative shrink-0 ${landsLate(all, hit) ? 'fx-late' : ''}`} data-hero={side} aria-hidden="true">
        <div className={shakeClass(hit)}>
          <div
            className={`hero-portrait ${foe ? 'hero-foe' : `hero-you ${avatar ? 'avatar-ring' : ''}`}`}
            data-avatar={foe ? undefined : avatar}
            data-low={low || undefined}
            data-out={hp <= 0 || undefined}
          >
            <HeroFace id={face} />
            {hit && <span key={hit.id} className="hero-flash" />}
            {hit && <Burst key={`burst-${hit.id}`} crit={hit.crit} />}
          </div>
        </div>
        {numbers.length > 0 && (
          <span className={`pointer-events-none absolute left-1/2 top-1/2 z-30 ${foe ? 'fx-in-place' : 'fx-above'}`}>
            {numbers.map((e) => <FloatNumber key={e.id} fx={e} className="absolute" />)}
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <div className="min-w-0 truncate font-display text-[15px] sm:text-base lg:text-lg font-extrabold leading-tight text-white">{name}</div>
          {meta}
        </div>
        {/* A space nobody sees, so the count above never runs into the health
            for whoever reads this as text. */}
        {' '}
        <div className={`mt-0.5 flex items-center gap-1.5 ${hidden}`}>
          <span className="flex shrink-0 items-center gap-1 leading-none">
            <Heart
              className={`h-4 w-4 lg:h-5 lg:w-5 ${foe ? 'text-red-400' : 'text-emerald-300'} drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]`}
              fill="currentColor"
              aria-hidden="true"
            />
            {/* key-remount replays the pop on every HP change, so each hit reads. */}
            <motion.span
              key={hp}
              initial={{ scale: 1.6, color: '#fca5a5' }}
              animate={{ scale: 1, color: '#f7f1e8' }}
              transition={{ type: 'spring', stiffness: 400, damping: 14 }}
              className="inline-block min-w-[2.9rem] whitespace-nowrap font-display text-lg lg:text-xl font-extrabold leading-none tabular-nums"
            >
              {hp}<span className="text-xs font-bold text-plush-300">/{max}</span>
            </motion.span>
          </span>
          {/* The bar, and behind its fill the part a blow just took, which
              drains a beat later so the size of the hit can be seen. */}
          <span className="hero-bar relative block h-3 min-w-0 flex-1 lg:h-3.5">
            <span className="absolute inset-0 overflow-hidden rounded-full" aria-hidden="true">
              <span className="hero-bar-trail" style={{ transform: `translateX(-${100 - fillPercent((hp / max) * 100)}%)` }} />
            </span>
            <Progress
              value={(hp / max) * 100}
              className={`h-full w-full bg-transparent ${foe
                ? '[&>div]:bg-gradient-to-r [&>div]:from-red-700 [&>div]:to-rose-400'
                : '[&>div]:bg-gradient-to-r [&>div]:from-emerald-700 [&>div]:to-emerald-300'}`}
              aria-label={label}
            />
            <span className="hero-bar-ticks" style={{ backgroundSize: `${500 / max}% 100%` }} aria-hidden="true" />
          </span>
        </div>
        {chip}
      </div>
    </div>
  );
};

export default HeroPlate;
