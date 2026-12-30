import { useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import TeddyCard from '../TeddyCard';
import { describeCard } from '@/lib/abilities';
import { pressable } from '@/lib/a11y';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { handNameStripStyle } from '@/lib/handNameStrip';
import { describeMove, moveFace } from '@/lib/moveWords';
import { CARD_H, CARD_W, dress, fitHand, handState, softBreaks } from './pubTable';
import { keyboardFocus, useBox } from './pubKit';

// Under this many card pixels in view the name does not fit across the top, and
// under this scale it would be five pixels high. Either way the visible slice
// wears it instead, drawn outside the card's zoom so it keeps its size.
const STRIP_UNDER = 88;
const STRIP_ZOOM = 0.8;

/**
 * The hand, along the foot of the table. Cards overlap as it grows and always
 * keep 44px of themselves in reach.
 *
 * A finger's first tap lifts a card and shows it large, and the second plays
 * it, because overlapped cards hide their cost and a brawl has no take-backs.
 * A mouse, the keyboard and a screen reader play at once: they could read it
 * first.
 */
export default function PubHand({ view, moves, yours, zoom, raisedId, onRaise, onPlay, onLook }) {
  const [boxRef, box] = useBox();
  const finger = useRef(false);
  const cards = view.self?.hand || [];
  const { step, scroll } = fitHand(box.w, cards.length, zoom);
  const w = CARD_W * zoom;
  const lift = Math.round(14 * zoom);
  return (
    <div ref={boxRef} className="w-full" data-pub-hand="">
      <ul
        aria-label={`Your hand, ${cards.length} ${cards.length === 1 ? 'card' : 'cards'}`}
        className={`flex items-end ${scroll ? 'overflow-x-auto overscroll-x-contain' : 'justify-center'}`}
        style={{ height: CARD_H * zoom + lift + 6, paddingInline: 4 }}
      >
        <AnimatePresence initial={false}>
          {cards.map((raw, index) => {
            const card = dress(raw);
            const { cost, open, why } = handState(raw, view, moves);
            const raised = raisedId === raw.instanceId;
            const last = index === cards.length - 1;
            const strip = !raised && (zoom < STRIP_ZOOM || (!last && step / zoom < STRIP_UNDER));
            const press = () => {
              const touched = finger.current;
              finger.current = false;
              if (touched && !raised) {
                onRaise(raw);
                return;
              }
              onPlay(raw, index);
            };
            const words = describeCard(card, { cost, move: describeMove(card, { playing: true }) });
            return (
              <motion.li
                key={raw.instanceId}
                initial={{ opacity: 0, y: 24 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -30 }}
                transition={{ duration: 0.18 }}
                data-hand-card={raw.instanceId}
                className="group relative shrink-0"
                style={{ width: last ? w : step, height: CARD_H * zoom, zIndex: raised ? 30 : index }}
                onPointerEnter={(event) => { if (event.pointerType === 'mouse') onLook(raw, 'hand'); }}
                onClick={open ? undefined : () => onRaise(raw)}
              >
                <div
                  className={`relative transition-transform duration-150 ${open ? 'group-hover:-translate-y-1.5' : ''}`}
                  style={raised ? { transform: `translateY(-${lift}px)` } : undefined}
                >
                  <div
                    {...pressable(press, `Play ${card.name}`, open)}
                    {...(open ? {
                      'aria-describedby': `pub-hand-${raw.instanceId}`,
                      onPointerDown: (event) => { finger.current = event.pointerType === 'touch' || event.pointerType === 'pen'; },
                      onKeyDown: (event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return;
                        event.preventDefault();
                        if (event.repeat) return;
                        finger.current = false;
                        press();
                      },
                      onFocus: (event) => { if (keyboardFocus(event.currentTarget)) onLook(raw, 'hand'); },
                    } : {})}
                    data-hand-press={open ? index : undefined}
                    className={`relative h-36 w-24 rounded-[10px] ${open ? `cursor-pointer shadow-[0_0_0_2px_rgba(251,191,36,0.75),0_0_16px_2px_rgba(251,191,36,0.3)] ${FOCUS_OUTLINE}` : ''}`}
                    style={{ zoom }}
                  >
                    <div aria-hidden="true">
                      <TeddyCard
                        teddy={card}
                        lift={false}
                        costDelta={cost - card.cost}
                        move={moveFace(card, { playing: true })}
                        dimmed={yours && !open && view.phase === 'main'}
                        hideName={strip}
                        artLoading="eager"
                      />
                    </div>
                  </div>
                  {strip && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute left-0 z-20 line-clamp-4 overflow-hidden rounded-r-md bg-night-950/90 px-0.5 py-1 text-center font-display font-extrabold text-white [hyphens:manual] [overflow-wrap:break-word]"
                      style={{ ...handNameStripStyle(Math.min(step, w)), top: 24 * zoom }}
                    >
                      {softBreaks(card.name)}
                    </span>
                  )}
                </div>
                <span id={`pub-hand-${raw.instanceId}`} className="sr-only">
                  {`${open ? '' : `${card.name}. `}${words}${why ? ` ${why}` : ''}`}
                </span>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
    </div>
  );
}
