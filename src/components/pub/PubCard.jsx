import { Crosshair, Ghost } from 'lucide-react';
import { motion } from 'framer-motion';
import TeddyCard, { legibleSize } from '../TeddyCard';
import { arrivalChip, describeCard } from '@/lib/abilities';
import { pressable } from '@/lib/a11y';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { describeMove, moveFace } from '@/lib/moveWords';
import { attackAuraNote, effectiveAttack } from '@/utils/battleUtils';
import { CARD_H, CARD_W, dress } from './pubTable';
import { keyboardFocus, useHold } from './pubKit';

/** The figures a card on the table shows, with what its side is adding to them. */
export const tableWords = (card, field, health) => {
  const attack = card.type === 'action' ? effectiveAttack(card, field, { health }) : card.attack;
  return { attack, aura: attackAuraNote(card, field, { health }) };
};

const Mark = ({ children, zoom, className = 'bg-night-950/90 text-plush-100 ring-1 ring-white/15' }) => {
  const size = legibleSize(10, zoom);
  return (
    <span
      className={`max-w-full rounded-full px-2 py-0.5 text-center font-semibold shadow-[0_2px_6px_rgba(0,0,0,0.6)] ${className}`}
      style={{ fontSize: size, lineHeight: `${Math.round(size * 1.2)}px`, ...(size > 10 ? { paddingInline: 3 } : {}) }}
    >
      {children}
    </span>
  );
};

/** The numbers that rise off a card or a health bar. Decoration: the log says them. */
export const Floats = ({ rows, size = 30 }) => rows.map((row) => (
  <span
    key={row.key}
    aria-hidden="true"
    className={`fx-float absolute left-1/2 top-1/2 z-30 font-display font-extrabold ${row.amount < 0 ? 'text-red-300' : 'text-emerald-300'}`}
    style={{ fontSize: size }}
  >
    {row.amount < 0 ? `−${-row.amount}` : `+${row.amount}`}
  </span>
));

const LIT = {
  ready: 'shadow-[0_0_0_2px_rgba(251,191,36,0.85),0_0_16px_3px_rgba(251,191,36,0.35)]',
  // One that cannot swing and still has its own move to press.
  move: 'shadow-[0_0_0_1px_rgba(251,191,36,0.6),0_0_14px_1px_rgba(251,191,36,0.3)]',
  picked: 'shadow-[0_0_0_3px_#fde68a,0_0_24px_6px_rgba(251,191,36,0.6)]',
  target: 'shadow-[0_0_0_3px_#f87171,0_0_22px_5px_rgba(239,68,68,0.55)]',
};

/**
 * One card on the table, either side. With `press` it is a control (its name is
 * what pressing does, its description the card); without, it is content, and
 * the card's name comes first. `onGlance` is a pointer or the keyboard passing
 * over it, `onRead` somebody asking to read it (a tap on a card that is not a
 * control, or a finger held on any of them). `canMove` lights the mark of a move
 * that can be pressed now. The face itself is hidden from a screen reader
 * both ways: the words beside it say all of it, in order.
 */
export default function PubCard({
  card: raw, side, zoom, field, health, press = null, name = '', pressed, lit = null, canMove = false, badge = '', floats = [], onGlance, onRead,
}) {
  const hold = useHold(() => onRead?.(raw, side));
  const card = dress(raw);
  const foe = side === 'foe';
  const { attack, aura } = tableWords(card, field, health);
  const words = describeCard(card, { attack, aura, move: describeMove(card, { playing: true }) });
  const face = moveFace(card, { playing: true });
  const id = `pub-${raw.instanceId}`;
  const bear = card.type === 'action';
  const resting = bear && (card.hasAttacked || card.summoningSick || card.hungover);
  const hit = floats.some((row) => row.amount < 0);
  return (
    <motion.li
      initial={{ opacity: 0, y: foe ? -14 : 14, scale: 0.92 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.7, rotate: foe ? 6 : -6 }}
      transition={{ duration: 0.22 }}
      className="relative shrink-0"
      style={{ width: CARD_W * zoom, height: CARD_H * zoom }}
      data-pub-card={raw.instanceId}
      {...hold}
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') onGlance?.(raw, side); }}
      onClick={press ? undefined : () => onRead?.(raw, side)}
    >
      <div
        {...pressable(press, name, !!press)}
        {...(press ? {
          'aria-describedby': id,
          'aria-pressed': pressed,
          onKeyDown: (event) => {
            ignoreKeyRepeat(event);
            if (event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
            event.preventDefault();
            press(event);
          },
          onFocus: (event) => { if (keyboardFocus(event.currentTarget)) onGlance?.(raw, side); },
        } : {})}
        data-lit={lit || undefined}
        className={`relative h-36 w-24 rounded-[10px] transition-[box-shadow] duration-150 ${press ? `cursor-pointer ${FOCUS_OUTLINE}` : ''} ${LIT[lit] || ''} ${lit === 'picked' ? '-top-1.5' : ''}`}
        style={{ zoom }}
      >
        <div aria-hidden="true" className={hit ? 'fx-hit' : undefined}>
          <TeddyCard
            teddy={card}
            variant="board"
            side={foe ? 'opponent' : 'player'}
            lift={false}
            wearRing={!foe}
            tauntActive={card.ability === 'taunt' && !card.stealthActive}
            attackDelta={bear ? attack - card.attack : 0}
            raisedNote={aura || 'a Royal ally'}
            move={face && { ...face, state: canMove ? 'ready' : card.moveUsed ? 'spent' : null }}
            resting={resting && lit !== 'target'}
            nameless={zoom < 0.8}
            zoom={zoom}
            artVariant={zoom > 1.1 ? 'responsive' : 'thumb'}
            artLoading="eager"
          />
          {hit && <span className="fx-flash" />}
          {card.stealthActive && (
            <span className="absolute inset-x-0 top-[27px] z-10 flex justify-center bg-purple-800/95 py-0.5 text-white">
              <span className="inline-flex items-center gap-1 text-[10px] font-bold leading-[14px]" style={{ fontSize: legibleSize(10, zoom) }}>
                <Ghost className="h-3 w-3" strokeWidth={2.4} />
                Hidden
              </span>
            </span>
          )}
          <span className="absolute inset-x-0 bottom-[37px] z-10 flex justify-center">
            {badge && lit === 'target'
              ? <Mark zoom={zoom} className="bg-red-800 text-white ring-1 ring-red-200/60">{badge}</Mark>
              : bear && (
                card.hungover ? <Mark zoom={zoom}>Hungover</Mark>
                  : card.hasAttacked ? <Mark zoom={zoom}>Exhausted</Mark>
                    : card.summoningSick ? <Mark zoom={zoom}>{arrivalChip(card)}</Mark> : null
              )}
          </span>
          {lit === 'target' && (
            <span className="absolute -right-1.5 -top-1.5 z-20 grid h-7 w-7 place-items-center rounded-full bg-red-700 text-white ring-2 ring-night-950">
              <Crosshair className="h-4 w-4" strokeWidth={2.6} />
            </span>
          )}
        </div>
      </div>
      <span id={id} className="sr-only">{press ? words : `${card.name}. ${words}`}</span>
      <Floats rows={floats} />
    </motion.li>
  );
}
