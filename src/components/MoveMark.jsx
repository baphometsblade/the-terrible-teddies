import { Bell, Infinity as Always, Pointer } from 'lucide-react';

// The three kinds of move a bear can have, each with one picture everywhere it
// is drawn: always on, waiting for its moment, or yours to press.
export const MOVE_ICONS = { passive: Always, conditional: Bell, activated: Pointer };

/** The kind's picture alone, for a line of text. */
export const MoveIcon = ({ kind, className = '', ...props }) => {
  const Icon = MOVE_ICONS[kind] || Always;
  return <Icon aria-hidden="true" strokeWidth={2.5} className={className} {...props} />;
};

/**
 * The mark in the corner of a card on the table. Brass and lit when the move can
 * be pressed right now, dark otherwise, and dim once it is spent. Decorative:
 * the card's words say the move and the button says its price. It grows as the
 * row shrinks, so it is never under 14px on screen.
 */
const MoveMark = ({ kind, state, zoom = 1, className = '' }) => {
  const size = Math.round(Math.min(24, Math.max(18, 14 / zoom)));
  const ready = state === 'ready';
  return (
    <span
      aria-hidden="true"
      data-move-mark={kind}
      data-move-state={state || undefined}
      className={`pointer-events-none grid place-items-center rounded-full ring-1 shadow-[0_2px_4px_rgba(0,0,0,0.6)] ${ready
        ? 'text-night-950 ring-night-950'
        : `bg-night-950/90 ring-brass-300/50 ${state === 'spent' ? 'text-plush-400' : 'text-brass-300'}`} ${className}`}
      style={{
        width: size,
        height: size,
        ...(ready ? { background: 'linear-gradient(180deg, #fde68a 0%, #fbbf24 45%, #d97706 100%)' } : {}),
      }}
    >
      <MoveIcon kind={kind} style={{ width: size * 0.62, height: size * 0.62 }} />
    </span>
  );
};

export default MoveMark;
