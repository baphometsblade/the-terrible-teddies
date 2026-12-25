// The classes and small hooks the Pub Brawl screens share.
import { useCallback, useEffect, useRef, useState } from 'react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { secondsLeft } from './pubTable';

/** A labelled control: 44px at least, either way. Its material is the caller's. */
export const BTN = `inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl px-4 font-display text-base font-bold ${FOCUS_OUTLINE} disabled:cursor-not-allowed disabled:opacity-55`;

/** A square icon control. */
export const ICON_BTN = `inline-grid h-11 w-11 shrink-0 place-items-center rounded-xl ${FOCUS_OUTLINE}`;

/**
 * The size of an element, followed as it changes. Zero until it is measured,
 * and for good where there is no ResizeObserver (jsdom). React calls the ref
 * with null as the element goes, which is what stops the watching: an effect's
 * cleanup would stop it for good on StrictMode's second pass.
 */
export function useBox() {
  const [box, setBox] = useState({ w: 0, h: 0 });
  const observer = useRef(null);
  const ref = useCallback((node) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!node || typeof ResizeObserver !== 'function') return;
    observer.current = new ResizeObserver(([entry]) => {
      const w = Math.floor(entry.contentRect.width);
      const h = Math.floor(entry.contentRect.height);
      setBox((was) => (was.w === w && was.h === h ? was : { w, h }));
    });
    observer.current.observe(node);
  }, []);
  return [ref, box];
}

/** Whether the focus came from the keyboard, where the engine can say. */
export const keyboardFocus = (node) => {
  try {
    return node.matches(':focus-visible');
  } catch {
    return false;
  }
};

/**
 * The focus is nowhere: on the page itself, on something that has gone, or on a
 * card that has stopped being a control (a browser moves off one of those a
 * moment later, and by then nobody is looking).
 */
export const focusLost = () => {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected
    || (active.tabIndex < 0 && !active.hasAttribute('tabindex'));
};

const HOLD_MS = 420;

/**
 * A finger held on a card, which reads it instead of pressing it. Spread the
 * handlers on the card; the click that follows the lift is swallowed.
 */
export function useHold(onHold) {
  const timer = useRef(null);
  const held = useRef(false);
  const stop = useCallback(() => clearTimeout(timer.current), []);
  useEffect(() => stop, [stop]);
  return {
    onPointerDown: (event) => {
      held.current = false;
      if (event.pointerType === 'mouse') return;
      stop();
      timer.current = setTimeout(() => {
        held.current = true;
        onHold();
      }, HOLD_MS);
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onPointerLeave: stop,
    onContextMenu: (event) => { if (held.current) event.preventDefault(); },
    onClickCapture: (event) => {
      if (!held.current) return;
      held.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

/**
 * Whole seconds until a deadline, on the server's clock (`skew`). Each reader
 * keeps its own, so a tick redraws a number and not the table around it.
 */
export function useSeconds(deadline, skew = 0) {
  const [seconds, setSeconds] = useState(() => secondsLeft(deadline, Date.now(), skew));
  useEffect(() => {
    const read = () => setSeconds(secondsLeft(deadline, Date.now(), skew));
    read();
    if (!deadline) return undefined;
    const timer = setInterval(read, 250);
    return () => clearInterval(timer);
  }, [deadline, skew]);
  return seconds;
}

/** Milliseconds since a moment, to the second. */
export function useWaited(since) {
  const [waited, setWaited] = useState(() => Math.max(0, Date.now() - since));
  useEffect(() => {
    const read = () => setWaited(Math.max(0, Date.now() - since));
    read();
    const timer = setInterval(read, 1000);
    return () => clearInterval(timer);
  }, [since]);
  return waited;
}
