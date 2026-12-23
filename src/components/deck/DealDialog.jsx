import { useId, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Check, HeartPulse, Swords, Wand2, Zap } from 'lucide-react';
import { DialogClose, Medallion } from '@/components/ui/game-chrome';
import { useDialog } from '@/hooks/useDialog';
import { sameDeck } from '@/lib/deck';
import { DECK_SIZE, DECK_STYLES, dealDeck, deckShape } from '@/lib/deckTools';
import { FOCUS_OUTLINE, FOCUS_RING } from '@/lib/focus';
import { ignoreKeyRepeat, useArmedAfterOpen } from '@/lib/keyRepeat';
import CardStrip from './CardStrip';
import { DEAL_COPY, STYLE_COPY } from './deckCopy';

const Stat = ({ icon: Icon, tone, value, noun, fill = 'none' }) => (
  <span className="inline-flex items-center gap-1">
    <Icon aria-hidden="true" className={`h-3.5 w-3.5 ${tone}`} fill={fill} strokeWidth={2.4} />
    <span className="font-display text-[15px] font-extrabold leading-none tabular-nums text-white">{value}</span>
    <span className="sr-only">{noun}</span>
  </span>
);

/**
 * "Deal me a deck": the three styles, each showing the very ten it would deal
 * (the dealer is deterministic, so what a tile shows is what the press gives).
 * One press deals into the builder and closes; nothing here touches the battle
 * deck. With a part-built deck in the builder it deals round it unless told to
 * start fresh, so a press never throws cards away unasked.
 */
const DealDialog = ({ deck, pool, onDeal, onClose }) => {
  const ref = useDialog(onClose);
  const titleId = useId();
  const leadId = useId();
  // The second tap of a double tap on the button that opened this lands on
  // whichever tile came up under it.
  const { armed, whenArmed } = useArmedAfterOpen();
  const partial = deck.length > 0 && deck.length < DECK_SIZE;
  const [round, setRound] = useState(partial);
  const deals = useMemo(() => {
    const keep = round ? deck : [];
    return DECK_STYLES.map(({ id }) => {
      const cards = dealDeck({ pool, style: id, keep });
      return { id, cards, shape: deckShape(cards), same: sameDeck(cards.map((c) => c.id), deck.map((c) => c.id)) };
    });
  }, [deck, pool, round]);
  const seg = (on) => `inline-flex h-11 flex-1 items-center justify-center rounded-lg px-3 text-[13px] font-semibold whitespace-nowrap ${on ? `seg-on ${FOCUS_OUTLINE}` : `seg-off ${FOCUS_RING}`}`;

  return (
    <motion.div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={leadId}
      data-deal-dialog=""
      initial={{ scale: 0.94, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.96, opacity: 0 }}
      className="dialog-panel relative my-auto w-full max-w-md rounded-2xl p-4 sm:p-6 md:max-w-4xl"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={ignoreKeyRepeat}
    >
      <div className="flex items-center gap-3 pr-12">
        <Medallion icon={Wand2} />
        <div className="min-w-0">
          <h2 id={titleId} className="font-display text-xl font-extrabold leading-tight text-white">{DEAL_COPY.title}</h2>
          <p className="label-caps mt-1 text-[10px] text-brass-200">{DEAL_COPY.kicker}</p>
        </div>
      </div>
      <p id={leadId} className="mt-3 text-sm leading-snug text-plush-200">{DEAL_COPY.lead}</p>

      {partial && (
        <div role="group" aria-label={DEAL_COPY.choice} className="seg-well mt-3 flex gap-1 md:max-w-xs">
          <button type="button" aria-pressed={round} onClick={() => setRound(true)} className={seg(round)}>{DEAL_COPY.keep(deck.length)}</button>
          <button type="button" aria-pressed={!round} onClick={() => setRound(false)} className={seg(!round)}>{DEAL_COPY.fresh}</button>
        </div>
      )}

      <ul className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-3 md:gap-3">
        {deals.map(({ id, cards, shape, same }, i) => {
          const copy = STYLE_COPY[id];
          return (
            <li key={id} className="flex">
              <button
                type="button"
                data-style={id}
                data-autofocus={i === 0 ? '' : undefined}
                onClick={whenArmed(() => onDeal({ style: id, cards, round }))}
                className={`tile-glass flex w-full flex-col rounded-2xl p-3 text-left sm:p-4 ${FOCUS_OUTLINE} ${armed ? '' : 'pointer-events-none'}`}
              >
                <span className="flex w-full items-baseline justify-between gap-2 md:flex-col-reverse md:gap-1.5">
                  <span className="font-display text-lg font-extrabold leading-tight text-white">{copy.name}</span>
                  <span className="label-caps shrink-0 text-[10px] text-brass-200">{copy.tag}</span>
                </span>
                <span className="mt-1 text-sm font-semibold leading-snug text-plush-100">{copy.does}</span>
                <span className="text-[13px] leading-snug text-plush-300 md:min-h-[2.75em]">{copy.joke}</span>
                <CardStrip cards={cards} className="mb-2.5 mt-2.5 w-full grid-cols-10 md:mt-3 md:grid-cols-5 md:gap-1.5" />
                <span className="mt-auto flex w-full min-h-5 items-center gap-3.5">
                  <Stat icon={Swords} tone="text-red-300" value={shape.attack} noun="attack in all," />
                  <Stat icon={HeartPulse} tone="text-emerald-300" value={shape.health} noun="health in all," />
                  <Stat icon={Zap} tone="text-brass-300" fill="currentColor" value={shape.average.toFixed(1)} noun="average cost." />
                  {same && (
                    <span className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-emerald-300">
                      <Check aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2.8} />
                      {DEAL_COPY.same}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <DialogClose label="Close" onClick={onClose} className="absolute right-4 top-4 sm:right-6 sm:top-6" />
    </motion.div>
  );
};

export default DealDialog;
