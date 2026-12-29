import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { dismissOutage, outageActive, subscribeHealth } from '@/lib/supabaseHealth';
import { readOnline } from '@/lib/network';
import { FOCUS_OUTLINE } from '@/lib/focus';

// The device is online and the backend is not. The offline line already
// covers a phone with no signal; this one is the club's books specifically,
// and it stays until a later call succeeds or the player sends it away.
//
// It lies across the top of the page, where every screen has a control ("←
// Menu", the menu's header), so it takes room instead of covering them: its
// height is written to --top-room, which the screens start below
// (src/lib/safeArea.js). It scrolls away with the page, so it is never over
// anything scrolled under it either. A battle is played without it, like the
// cookie bar: the board is fitted to the screen already, and on a short phone
// it has nothing left to give. It is back when the fight is over.
const BackendNotice = () => {
  const [open, setOpen] = useState(() => outageActive() && readOnline());
  const [inBattle, setInBattle] = useState(() => document.documentElement.dataset.screen === 'battle');
  const barRef = useRef(null);

  useEffect(() => subscribeHealth(() => {
    setOpen(outageActive() && readOnline());
  }), []);

  useEffect(() => {
    const on = () => { if (!readOnline()) setOpen(false); };
    window.addEventListener('offline', on);
    window.addEventListener('online', on);
    return () => {
      window.removeEventListener('offline', on);
      window.removeEventListener('online', on);
    };
  }, []);

  useEffect(() => {
    const read = () => setInBattle(document.documentElement.dataset.screen === 'battle');
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-screen'] });
    return () => observer.disconnect();
  }, []);

  const visible = open && !inBattle;

  // Measured, because the words wrap differently at 320 and at 1280. The
  // height includes the status bar's inset, which the line is padded by.
  useLayoutEffect(() => {
    const el = barRef.current;
    if (!visible || !el) return undefined;
    const root = document.documentElement;
    const write = () => root.style.setProperty('--top-room', `${Math.ceil(el.getBoundingClientRect().height)}px`);
    write();
    root.dataset.outage = 'open';
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(write);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      root.style.removeProperty('--top-room');
      delete root.dataset.outage;
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <div ref={barRef} className="absolute inset-x-0 top-0 z-30 border-b border-white/15 bg-night-950 px-4 pb-1 pt-[calc(0.25rem+env(safe-area-inset-top))]">
      <div className="mx-auto flex w-full max-w-xl items-center justify-between gap-3" role="status">
        <p className="text-xs font-semibold leading-tight text-plush-100 sm:text-sm">
          The club&apos;s books aren&apos;t answering. You can keep playing on this device.
        </p>
        <button
          type="button"
          onClick={() => { dismissOutage(); setOpen(false); }}
          className={`btn-glass inline-flex h-11 shrink-0 items-center justify-center rounded-xl px-3 font-display text-sm font-bold ${FOCUS_OUTLINE}`}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
};

export default BackendNotice;
