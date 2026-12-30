import { useLayoutEffect } from 'react';
import { motionReduced } from '@/lib/combatJuice';
import { rectOf } from './slots';

const middle = (el) => {
  const r = rectOf(el);
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
};

/** Where a hand card is, as the start of its trip to the table. */
export const liftFrom = (el) => {
  if (!el) return null;
  const r = rectOf(el);
  // The hand is fanned, and a turned card's box is wider than the card: its
  // height is the truer measure of how large it is drawn (a card is 2 by 3).
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: Math.min(r.width, (r.height * 2) / 3) };
};

/**
 * How a row of bears moves when one joins it or leaves. A card played from the
 * hand travels from where it was (`lifts`: card id to liftFrom's answer, put
 * there by whoever plays it) and is set down; the ones already there slide
 * along to make room rather than jumping.
 *
 * It watches the row itself, since a dead bear leaves the page when its exit
 * is over, which renders nothing here. Only the card inside its slot is moved,
 * so every measurement of a slot stays true while one is on its way.
 */
export function useRowMotion(rowRef, lifts, key) {
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row || typeof MutationObserver === 'undefined') return undefined;
    let places = new Map();
    const slots = () => [...row.querySelectorAll(':scope > [data-card-id]')];
    const note = () => { places = new Map(slots().map((el) => [el.dataset.cardId, middle(el).x])); };
    const moved = () => {
      const was = places;
      note();
      const still = motionReduced();
      for (const el of slots()) {
        const id = el.dataset.cardId;
        const card = el.firstElementChild;
        const lift = lifts.current.get(id);
        lifts.current.delete(id);
        if (still || !card?.animate || !el.offsetWidth) continue;
        const to = middle(el);
        const zoom = to.w / el.offsetWidth;
        if (lift && !was.has(id)) {
          const dx = (lift.x - to.x) / zoom;
          const dy = (lift.y - to.y) / zoom;
          card.animate([
            { transform: `translate(${dx}px, ${dy}px) scale(${lift.w / to.w})`, easing: 'cubic-bezier(0.25, 0.7, 0.35, 1)' },
            { transform: 'translate(0, -10px) scale(1.12)', offset: 0.68, easing: 'cubic-bezier(0.6, 0, 1, 0.7)' },
            { transform: 'translate(0, 0) scale(1)' },
          ], { duration: 330 });
        } else if (was.has(id) && Math.abs(was.get(id) - to.x) > 2) {
          card.animate([
            { transform: `translateX(${(was.get(id) - to.x) / zoom}px)` },
            { transform: 'translateX(0)' },
          ], { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
        }
      }
    };
    note();
    const joins = new MutationObserver(moved);
    joins.observe(row, { childList: true });
    // Resized or drawn at another size: the slots have moved, and nobody slid.
    const fits = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(note);
    fits?.observe(row);
    if (fits && row.parentElement) fits.observe(row.parentElement);
    return () => { joins.disconnect(); fits?.disconnect(); };
  }, [rowRef, lifts, key]);
}
