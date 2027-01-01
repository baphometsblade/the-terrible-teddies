import { createContext, useLayoutEffect } from 'react';
import { bearSlot, rectOf } from './slots';

// How long a combat effect (a floating number, a shake, a flash) lives.
export const FX_MS = 1150;

// The board's live combat events (see pushFx), for the cards and meters that
// draw them. Context rather than props on purpose: a card that has just died
// is still on screen for its exit, rendered by AnimatePresence from the
// element it had BEFORE it died — props frozen without the killing blow — but
// a context value still reaches it, so the dying card can draw its own hit.
export const FxContext = createContext([]);

// How a creature leaves the table: a flash, then it crumples and drops away
// toward its own side. The slot is held (invisible) for the rest of FX_MS, so
// its number finishes over the spot where it died instead of over whichever
// neighbour slides into it. With reduced motion — the OS setting, or the
// Animations switch through MotionConfig — it only fades, still holding the
// slot.
export const exitFor = (side, reduced) => (reduced
  ? { opacity: [1, 0, 0], transition: { duration: FX_MS / 1000, times: [0, 0.3, 1] } }
  : {
      // Whole until the blow has reached it (fx-strike-*, .fx-late).
      opacity: [1, 1, 1, 0, 0],
      scale: [1, 1, 1.08, 0.45, 0.45],
      rotate: [0, 0, -3, ...Array(2).fill(side === 'player' ? 16 : -16)],
      y: [0, 0, 0, ...Array(2).fill(side === 'player' ? 40 : -40)],
      // Filter animations repaint the whole card every frame. Scale, turn
      // and fade already read as a hit on a mid-range phone.
      transition: { duration: FX_MS / 1000, times: [0, 0.15, 0.25, 0.6, 1], ease: 'easeIn' },
    });

// A floating number: "−3" over a struck card, "+5" over a healed face. Pure
// decoration — the battle log is the accessible record of every hit — and the
// motion is CSS (index.css, .fx-float), so it stops with the Animations
// switch and reduced motion.
const FX_TONE = {
  damage: 'text-red-300',
  heal: 'text-emerald-300',
  buff: 'text-brass-200',
};
export const FloatNumber = ({ fx, className = '' }) => (
  <span
    className={`fx-float font-display text-[26px] font-extrabold leading-none tabular-nums ${fx.crit ? 'fx-crit' : ''} ${FX_TONE[fx.tone] ?? FX_TONE.damage} ${className}`}
    style={{ '--fx-i': fx.stack ?? 0, ...(fx.crit ? { color: '#fde68a' } : {}) }}
  >
    {fx.text}
    {fx.flavor ? <span className="fx-flavor">{fx.flavor}</span> : null}
  </span>
);

// The newest hit in a list of events, and a class that restarts the shake for
// each new one: re-adding the same class name does not replay a CSS animation,
// so two hits inside FX_MS alternate between two identical keyframe names.
export const latestHit = (events) => events.reduce((last, e) => (e.hit && (!last || e.id > last.id) ? e : last), null);
export const shakeClass = (hit) => (hit ? (hit.id % 2 ? 'fx-hit' : 'fx-hit-alt') : '');

// A blow lands when the attacker gets there, not when it sets off. The events
// of one blow are pushed together, so their ids are neighbours.
const NEIGHBOURS = 5;
const near = (a, b) => Math.abs(a.id - b.id) <= NEIGHBOURS;
export const landsLate = (all, hit) => Boolean(hit) && all.some((e) => e.strike && e.id < hit.id && near(e, hit));

/**
 * Points a lunge at what it is hitting. The keyframes (index.css, fx-strike-up
 * and -down) carry the attacker by --lunge-x and --lunge-y, and without them
 * by a short step straight ahead, which is all a blow that hits nobody does.
 */
export const useLunge = (ref, strike, all, side) => {
  const id = strike?.id;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || id == null) return;
    const board = el.closest('.game-surface');
    const hit = all
      .filter((e) => e.hit && e.id > id && near(e, strike) && (e.face ? e.face !== side : e.card !== strike.card))
      .sort((a, b) => a.id - b.id)[0];
    const mark = hit && (hit.face ? board?.querySelector(`[data-hero="${hit.face}"]`) : bearSlot(board, hit.card));
    el.style.removeProperty('--lunge-x');
    el.style.removeProperty('--lunge-y');
    if (!mark) return;
    const from = rectOf(el);
    const to = rectOf(mark);
    if (!from.width || !el.offsetWidth) return;
    // The rows are drawn with a CSS zoom, and a transform inside one is
    // measured in the row's own pixels.
    const zoom = from.width / el.offsetWidth;
    const dx = (to.left + to.width / 2 - from.left - from.width / 2) / zoom;
    const dy = (to.top + to.height / 2 - from.top - from.height / 2) / zoom;
    // Far enough to touch, not so far that it stands on them. A face is up on
    // the rail, which lies over the felt.
    const far = Math.hypot(dx, dy) || 1;
    const short = hit.face ? from.height * 0.5 + to.height * 0.6 : from.height * 0.55;
    const reach = Math.max(0, far - short / zoom) / far;
    el.style.setProperty('--lunge-x', `${(dx * reach).toFixed(1)}px`);
    el.style.setProperty('--lunge-y', `${(dy * reach).toFixed(1)}px`);
    // Asked once for each strike: `all` is new with every event.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
};

// What comes out of a bear that has been hit: stuffing.
const PUFFS = [[-46, -30], [44, -38], [-30, 34], [50, 18], [4, -56], [-58, 6], [22, 46]];
export const Burst = ({ crit }) => (
  <span className={`fx-burst ${crit ? 'fx-burst-crit' : ''}`} aria-hidden="true">
    <span className="fx-ring" />
    {PUFFS.map(([x, y], i) => (
      <span key={i} className="fx-puff" style={{ '--x': `${x}px`, '--y': `${y}px`, '--s': 0.7 + (i % 3) * 0.25 }} />
    ))}
  </span>
);
