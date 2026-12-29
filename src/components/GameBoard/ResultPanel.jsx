import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { motion } from 'framer-motion';

/**
 * The result panel's shell: the account of the fight in a scroller, and the
 * buttons in a foot under it. A receipt with a level-up on it is taller than
 * a phone, so one end of the panel used to be off the screen. It was scrolled
 * down to Play Again as it opened, and the headline of a win was the part
 * nobody saw. Now it opens at the top and the foot does not move. While there
 * is more under the fold the scroller fades out into the foot with an arrow.
 *
 * It also says where the foot starts (html[data-result] and --result-foot), so
 * that an achievement or a level-up raised by the fight sits on top of the
 * foot rather than across the headline (index.css). Read from the layout
 * (offsetTop), not from the screen: the panel is still growing to its size
 * when it is first measured.
 */
const ResultPanel = ({ won, foot, children }) => {
  const panelRef = useRef(null);
  const scrollRef = useRef(null);
  const footRef = useRef(null);
  const [more, setMore] = useState(false);

  const read = useCallback(() => {
    const panel = panelRef.current;
    const scroller = scrollRef.current;
    if (!panel || !scroller) return;
    // A pixel's slack: a scroller at its end can stop a fraction short.
    setMore(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 1);
    const root = document.documentElement;
    const dialog = panel.offsetParent;
    if (!dialog) return;
    root.style.setProperty('--result-foot', `${dialog.clientHeight - panel.offsetTop - footRef.current.offsetTop}px`);
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.result = '';
    read();
    // The level-up and the shop nudge arrive after the panel does, and opening
    // "How the night went" makes it longer.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    for (const node of [scrollRef.current, scrollRef.current.firstElementChild, footRef.current]) observer?.observe(node);
    window.addEventListener('resize', read);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', read);
      delete root.dataset.result;
      root.style.removeProperty('--result-foot');
    };
  }, [read]);

  return (
    <motion.div
      ref={panelRef}
      initial={{ scale: 0.85, y: 30 }}
      animate={{ scale: 1, y: 0 }}
      className={`relative my-auto flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-2xl text-center dialog-panel ${won ? 'trim-brass' : ''}`}
    >
      {/* The light the medallion sits in: amber for a win, a cold
          wash for a loss. */}
      <div
        aria-hidden="true"
        className={`absolute inset-x-0 top-0 h-48 pointer-events-none ${won
          ? 'bg-[radial-gradient(ellipse_60%_80%_at_50%_0%,rgba(251,191,36,0.28),transparent_70%)]'
          : 'bg-[radial-gradient(ellipse_60%_80%_at_50%_0%,rgba(129,140,248,0.16),transparent_70%)]'}`}
      />
      <div
        ref={scrollRef}
        data-result-scroll=""
        role="region"
        aria-label="How it went"
        // A stop of its own, so the keys can scroll it: on a plain result
        // nothing inside it takes the focus.
        tabIndex={0}
        onScroll={read}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brass-300"
      >
        <div className="px-6 pb-4 pt-7 [@media(max-height:880px)]:pt-5 sm:px-8">{children}</div>
      </div>
      <div ref={footRef} data-result-foot="" className="relative shrink-0 px-6 pb-5 pt-3 sm:px-8 sm:pb-6 [@media(max-height:700px)]:pb-3 [@media(max-height:700px)]:pt-2">
        {/* A pixel in from the sides, so it does not wipe out the brass rim. */}
        <div
          aria-hidden="true"
          data-result-more=""
          className={`pointer-events-none absolute inset-x-px bottom-full flex h-14 items-end justify-center bg-gradient-to-t from-[color:var(--bar-panel)] from-15% to-transparent transition-opacity duration-150 ${more ? 'opacity-100' : 'opacity-0'}`}
        >
          <ChevronDown className="h-5 w-5 text-brass-200" strokeWidth={2.5} />
        </div>
        {foot}
      </div>
    </motion.div>
  );
};

export default ResultPanel;
