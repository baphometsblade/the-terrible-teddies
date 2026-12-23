import { forwardRef } from 'react';
import { Check, ChevronRight, Lock } from 'lucide-react';
import { FOCUS_OUTLINE, FOCUS_RING } from '@/lib/focus';
import { RARITY_METAL } from '@/lib/rarity';
import { useArmedAfterOpen } from '@/lib/keyRepeat';
import { beatProgress } from '@/lib/storyCampaign';
import { STORY_LINES } from '@/lib/storyScript';
import { Progress } from '@/components/ui/progress';
import { ArtOrEmoji } from '../TeddyCard';
import { Payout, RoomButton } from './bits';

const FILL = '[&>div]:bg-gradient-to-r [&>div]:from-brass-200 [&>div]:to-brass-500';

// The regular, hung in a brass frame under a picture light. A shut chapter
// keeps the picture on the wall with the light off: you can tell that somebody
// is there and not who. The name and the part are over the foot of it.
const Portrait = ({ card, part, shut }) => (
  <figure className="relative">
    <span aria-hidden="true" className="absolute inset-x-[34%] -top-1 z-10 h-1.5 rounded-full bg-gradient-to-b from-brass-200 to-brass-600 shadow-[0_2px_6px_rgba(0,0,0,0.7)]" />
    <div className="rounded-xl p-[3px] shadow-[0_18px_30px_-18px_rgba(0,0,0,0.95)]" style={{ background: shut ? RARITY_METAL.common : RARITY_METAL.legendary }}>
      <div className="relative aspect-[16/10] overflow-hidden rounded-[10px] bg-night-950 sm:aspect-[3/4]">
        <div aria-hidden="true" data-regular={card.id} className={`absolute inset-0 grid place-items-center ${shut ? 'brightness-[0.28] saturate-0' : ''}`}>
          <ArtOrEmoji
            teddy={card}
            variant="responsive"
            sizes="(min-width: 1024px) 270px, (min-width: 640px) 230px, 94vw"
            loading="eager"
            emojiClassName="text-7xl"
            imgClassName="absolute inset-0 h-full w-full object-cover object-[50%_22%]"
          />
        </div>
        {!shut && (
          <span aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_70%_45%_at_50%_0%,rgba(253,230,138,0.22),transparent_70%)]" />
        )}
        {shut ? (
          <span aria-hidden="true" className="absolute inset-0 grid place-items-center">
            <span className="grid h-14 w-14 place-items-center rounded-full bg-night-950/80 ring-1 ring-inset ring-white/15">
              <Lock className="h-6 w-6 text-plush-200" strokeWidth={2.2} />
            </span>
          </span>
        ) : (
          <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/80 to-transparent px-3 pb-2.5 pt-10">
            <span className="block font-display text-base font-extrabold leading-tight text-brass-200">{card.name}</span>
            <span className="block text-xs leading-snug text-plush-100">{part}</span>
          </figcaption>
        )}
      </div>
    </div>
  </figure>
);

// One beat: what it asks, how far it has got, and the line it earns. The bar
// carries the words for a screen reader, so the figures beside it are hidden.
const Beat = ({ beat, told }) => (
  <li className="flex items-start gap-3">
    <span
      aria-hidden="true"
      className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full ring-1 ring-inset ${
        beat.met ? 'bg-emerald-400/15 ring-emerald-300/50' : 'bg-night-950/60 ring-white/15'}`}
    >
      {beat.met && <Check className="h-3.5 w-3.5 text-emerald-300" strokeWidth={3.2} />}
    </span>
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="font-display text-[15px] font-bold leading-tight text-white">
          {beat.label}
          {beat.met && <span className="sr-only">, done</span>}
        </p>
        <p data-beat={beat.id} className={`text-sm font-semibold tabular-nums ${beat.met ? 'text-emerald-300' : 'text-plush-100'}`}>
          {beatProgress(beat)}
        </p>
      </div>
      {beat.met
        ? <p className="mt-1 text-sm leading-snug text-plush-200">{told}</p>
        : (
          <Progress
            aria-label={`${beat.label}: ${beatProgress(beat)}`}
            value={(beat.have / beat.need) * 100}
            className={`mt-2 h-2 bg-night-950/70 ring-1 ring-inset ring-white/[0.08] ${FILL}`}
          />
        )}
    </div>
  </li>
);

// Where a chapter ends up: the closing line, then what happened next.
const Ending = forwardRef(function Ending({ chapter, page }, ref) {
  return (
    <div className="rounded-xl border-l-2 border-brass-400/70 bg-brass-400/[0.06] py-3 pl-4 pr-3">
      <p
        ref={ref}
        tabIndex={-1}
        data-closing=""
        className={`rounded font-display text-lg font-bold leading-snug text-brass-200 ${FOCUS_RING}`}
      >
        {chapter.closing}
      </p>
      <p className="mt-2 text-sm leading-relaxed text-plush-100">{page.after}</p>
    </div>
  );
});

// The way on. It appears where Close was a moment ago, so it sits out the
// second click of a double-click on that.
const NextChapter = ({ name, onNext }) => {
  const { armed, whenArmed } = useArmedAfterOpen();
  return (
    <RoomButton onClick={whenArmed(onNext)} className={armed ? '' : 'pointer-events-none'}>
      {`Next: ${name}`}
      <ChevronRight aria-hidden="true" className="h-4 w-4" strokeWidth={2.4} />
    </RoomButton>
  );
};

/**
 * One chapter, as large as the room allows: in play, to be closed, closed and
 * open to be read again, or shut and teasing.
 *
 * `fresh` is a chapter closed a moment ago. Its ending goes to the top, where
 * the button was that closed it; read again later, a chapter runs in order.
 * The heading ref takes the focus when another chapter is picked off the wall,
 * the closing ref when this one is closed.
 */
export const Chapter = ({
  chapter, page, card, total, before, next, fresh, onClose, onNext, headingRef, closingRef,
}) => {
  const { locked, claimed } = chapter;
  const closable = chapter.ready && !claimed;
  const state = claimed ? 'Closed' : locked ? 'Shut' : closable ? 'Ready' : 'In play';
  const ending = claimed && <Ending ref={closingRef} chapter={chapter} page={page} />;

  return (
    <article data-chapter={chapter.id} className="grid scroll-mt-6 gap-4 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:gap-5 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <Portrait card={card} part={page.part} shut={locked} />

      <div className="flex min-w-0 flex-col gap-3.5">
        <header>
          <p className="label-caps text-plush-200">
            {`Chapter ${chapter.number} of ${total}`}
            <span aria-hidden="true" className="px-1.5 text-plush-400">·</span>
            <span className="sr-only">, </span>
            <span className={claimed ? 'text-emerald-300' : locked ? 'text-plush-200' : 'text-brass-200'}>{state}</span>
          </p>
          <h3
            ref={headingRef}
            tabIndex={-1}
            className={`mt-1 rounded font-display text-[1.75rem] font-extrabold leading-tight text-white sm:text-3xl ${FOCUS_RING}`}
          >
            {chapter.name}
          </h3>
        </header>

        {fresh && ending}
        {fresh && next && <div><NextChapter name={next.name} onNext={onNext} /></div>}

        {locked ? (
          <>
            <p className="font-display text-lg font-bold leading-snug text-brass-200">{page.tease}</p>
            <div className="text-sm leading-relaxed text-plush-200">
              <p>{STORY_LINES.shut(before.name)}</p>
              <p className="mt-2">{STORY_LINES.wants}</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 marker:text-plush-400">
                {chapter.beats.map((beat) => <li key={beat.id}>{beat.label}</li>)}
              </ul>
            </div>
          </>
        ) : (
          <p className={`font-display text-lg font-bold leading-snug ${claimed ? 'text-white' : 'text-brass-200'}`}>{chapter.opening}</p>
        )}

        {closable && (
          <div className="panel-glass trim-brass relative flex flex-wrap items-center gap-3 rounded-xl p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_0_28px_-10px_rgba(251,191,36,0.6)]">
            <div className="min-w-[10rem] flex-1">
              <p className="text-sm font-semibold leading-snug text-plush-100">{STORY_LINES.ready}</p>
              <Payout coins={chapter.coins} packs={chapter.packs} className="mt-1.5" />
            </div>
            <RoomButton brass onClick={(e) => onClose(chapter, e.currentTarget)} className="min-h-12 max-sm:w-full">
              {`Close ${chapter.name}`}
            </RoomButton>
          </div>
        )}

        {!locked && (
          <>
            <p className="max-w-[62ch] text-[15px] leading-relaxed text-plush-100">{page.scene}</p>
            {claimed ? (
              <ul aria-label="How it went" className="max-w-[62ch] space-y-1.5">
                {chapter.beats.map((beat) => (
                  <li key={beat.id} className="flex items-start gap-2 text-sm leading-relaxed text-plush-200">
                    <Check aria-hidden="true" className="mt-1 h-3.5 w-3.5 shrink-0 text-emerald-300" strokeWidth={3} />
                    {page.told[beat.id]}
                  </li>
                ))}
              </ul>
            ) : (
              <ul aria-label="What it takes" className="space-y-3">
                {chapter.beats.map((beat) => <Beat key={beat.id} beat={beat} told={page.told[beat.id]} />)}
              </ul>
            )}
          </>
        )}

        {!fresh && ending}

        {!closable && (
          <p className="flex flex-wrap items-center gap-2 text-sm text-plush-200">
            {claimed ? 'Paid' : 'Closing it pays'}
            <Payout coins={chapter.coins} packs={chapter.packs} dim={claimed} />
          </p>
        )}
      </div>
    </article>
  );
};

const MARKS = { closed: 'closed', ready: 'ready to close', open: 'in play', shut: 'shut' };
const standing = (chapter) => (
  chapter.claimed ? 'closed' : chapter.locked ? 'shut' : chapter.ready ? 'ready' : 'open'
);

/** The eight regulars along the wall: every chapter, one press away. */
export const ChapterWall = ({ chapters, cards, picked, onPick }) => (
  <ol aria-label="Chapters" className="grid grid-cols-4 gap-2 min-[520px]:grid-cols-8 lg:gap-2.5">
    {chapters.map((chapter, i) => {
      const at = standing(chapter);
      const here = chapter.id === picked;
      return (
        <li key={chapter.id}>
          <button
            type="button"
            onClick={() => onPick(chapter.id)}
            aria-pressed={here}
            aria-label={`Chapter ${chapter.number}, ${chapter.name}, ${MARKS[at]}`}
            className={`relative block w-full rounded-lg p-[2px] transition-transform duration-150 hover:-translate-y-0.5 ${FOCUS_OUTLINE}`}
            style={{ background: here ? RARITY_METAL.legendary : 'rgba(255,255,255,0.14)' }}
          >
            <span className="relative block aspect-[3/4] overflow-hidden rounded-[6px] bg-night-950">
              <span className={`absolute inset-0 grid place-items-center ${at === 'shut' ? 'brightness-[0.3] saturate-0' : here ? '' : 'brightness-[0.75]'}`}>
                <ArtOrEmoji teddy={cards[i]} emojiClassName="text-2xl" imgClassName="absolute inset-0 h-full w-full object-cover" />
              </span>
              <span aria-hidden="true" className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black to-transparent pb-1 pt-5 text-center font-display text-sm font-extrabold tabular-nums text-white">
                {chapter.number}
              </span>
              {at !== 'open' && (
                <span
                  aria-hidden="true"
                  className={`absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full ${
                    at === 'closed' ? 'bg-emerald-300 text-night-950' : at === 'ready' ? 'bg-brass-300 text-night-950' : 'bg-night-950/85 text-plush-200'}`}
                >
                  {at === 'closed' && <Check className="h-3.5 w-3.5" strokeWidth={3.2} />}
                  {at === 'shut' && <Lock className="h-3 w-3" strokeWidth={2.6} />}
                  {at === 'ready' && <span className="font-display text-sm font-extrabold leading-none">!</span>}
                </span>
              )}
            </span>
          </button>
        </li>
      );
    })}
  </ol>
);
