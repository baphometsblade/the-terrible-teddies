import { useCallback, useEffect, useRef } from 'react';

// Pressing a card and pulling it: a bear at a target, a hand card onto the
// table. It is a second way to do what a tap already does, so nothing is only
// reachable by it, and a press that never travels is left alone to be a click.
//
// `begin` decides whether a press may become a drag: true, false (it never
// will), or null (ask again at the next move). The moves are read off the
// document, since the pointer leaves the card at once; the handlers are read
// from a ref, because a drag outlives the render it began in.
export const DRAG_SLOP = 12;

export function useCardDrag(handlers) {
  const live = useRef(handlers);
  live.current = handlers;
  const held = useRef(null);
  const stop = useRef(() => {});

  const press = useCallback((payload, e) => {
    // Ctrl and a click is a Mac's right click, whose release goes to the menu.
    if (e.button !== 0 || e.ctrlKey || e.isPrimary === false) return;
    const left = held.current;
    stop.current();
    if (left?.on) live.current.end(left.payload, null);
    const id = e.pointerId;
    const origin = { x: e.clientX, y: e.clientY };
    held.current = { payload, on: false };
    const point = (ev) => ({ x: ev.clientX, y: ev.clientY, dx: ev.clientX - origin.x, dy: ev.clientY - origin.y, type: ev.pointerType });
    const onMove = (ev) => {
      if (ev.pointerId !== id || !held.current) return;
      // Let go of where the page could not see it (another window, a menu): it
      // is over, or the card would hang on a mouse with nothing pressed.
      if (ev.pointerType === 'mouse' && !(ev.buttons & 1)) { finish(ev, false); return; }
      const p = point(ev);
      if (!held.current.on) {
        if (Math.hypot(p.dx, p.dy) < DRAG_SLOP) return;
        const go = live.current.begin(payload, p);
        if (go === false) stop.current();
        if (!go) return;
        held.current.on = true;
      }
      ev.preventDefault();
      live.current.move(payload, p);
    };
    const finish = (ev, dropped) => {
      if (ev && ev.pointerId !== id) return;
      const was = held.current;
      stop.current();
      if (!was?.on) return;
      // The browser may still call this press a click on whatever is under it.
      const swallow = (c) => { c.stopPropagation(); c.preventDefault(); };
      if (dropped) document.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => document.removeEventListener('click', swallow, { capture: true }), 60);
      live.current.end(payload, dropped ? point(ev) : null);
    };
    const onUp = (ev) => finish(ev, true);
    const onCancel = (ev) => finish(ev, false);
    document.addEventListener('pointermove', onMove, { passive: false });
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
    stop.current = () => {
      held.current = null;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onCancel);
      stop.current = () => {};
    };
  }, []);

  useEffect(() => () => stop.current(), []);
  return press;
}
