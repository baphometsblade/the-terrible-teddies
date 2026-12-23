import { useEffect, useLayoutEffect, useRef } from 'react';
import { Lightbulb, X } from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { anchorCoachTarget, revealCoachTarget } from '@/lib/coachAnchor';
import {
  COACH_AWAY, coachLine, coachStep, noteCoachedFight, sendCoachAway,
} from '@/lib/coach';
import { toast } from '@/components/ui/use-toast';
import './coach.css';

// Where the board draws each thing a line can mean. The cards carry their
// instance ids and the controls a data-coach-id, so the coach finds them
// without the board having to know what it is about to say.
const selectorFor = (target) => {
  if (!target) return null;
  if (target.kind === 'hand') return `[data-hand-id="${target.id}"]:not([inert])`;
  if (target.kind === 'field') return `[data-card-id="${target.id}"]:not([inert])`;
  if (target.kind === 'face') return '[data-face-attack]';
  return `[data-coach-id="${target.id}"]`;
};

// Move an attribute from the element that has it to the one that should. Kept
// off React's own attributes: the board re-renders its cards under this, and
// never touches a name it did not set.
const mark = (root, name, target) => {
  const selector = selectorFor(target);
  const next = selector ? root.querySelector(selector) : null;
  root.querySelectorAll(`[${name}]`).forEach((el) => { if (el !== next) el.removeAttribute(name); });
  if (next && !next.hasAttribute(name)) next.setAttribute(name, '');
  return next;
};

// Where a keyboard goes when the coach leaves: the turn's own control, or the
// battle log on Chuck's turn, when there is none. In that order, not the
// page's: a phone has a Battle log button in front of End Turn.
const FOCUS_NEXT = ['[data-coach-id="end"]', '[data-coach-id="keep"]', '[aria-label="Battle log"]'];

const REVEAL_MS = 350;

/**
 * The first-fights coach: one line above the hand, and a ring on the thing it
 * means. It sits in the board's own column, between the controls and the hand,
 * so there is nothing for it to cover, and it never takes a tap: the ring has
 * no pointer events and the only control is its own X.
 *
 * `table` is what coachStep reads (src/lib/coach.js). `boardRef` is where the
 * ring goes. `onAway` is the board letting go of it.
 */
const Coach = ({ boardRef, gameId, table, onAway }) => {
  const step = coachStep(table);
  // While a card is being dealt there is nothing new to say, and the last line
  // stays rather than blink. The ring does not: it would point at the past.
  const lastRef = useRef(null);
  if (step) lastRef.current = step;
  const shown = step ?? lastRef.current;
  const line = coachLine(shown);

  // A coached fight counts from the first decision made in it, once a deal.
  const countedRef = useRef(null);
  useEffect(() => {
    if (table.mulligan || countedRef.current === gameId) return;
    countedRef.current = gameId;
    noteCoachedFight();
  }, [table.mulligan, gameId]);

  // After every render, since a card is remounted or leaves without the step
  // changing. Nothing is written when the ring is already where it belongs.
  const placedRef = useRef(null);
  const revealRef = useRef(0);
  useLayoutEffect(() => {
    const root = boardRef.current;
    if (!root) return;
    const at = mark(root, 'data-coach-target', step?.target);
    mark(root, 'data-coach-about', step?.about);
    // Bring the card a new line means into view, once: a moment later, when a
    // card just drawn has landed and the hand has been fitted round it. After
    // that the row is the player's to scroll.
    if (at !== placedRef.current) {
      clearTimeout(revealRef.current);
      if (at) revealRef.current = setTimeout(() => revealCoachTarget(root), REVEAL_MS);
    }
    placedRef.current = at;
  });
  useEffect(() => () => clearTimeout(revealRef.current), []);
  useLayoutEffect(() => {
    const root = boardRef.current;
    // Tells the board's own small print to make room (coach.css).
    root?.setAttribute('data-coached', '');
    const place = () => anchorCoachTarget(root);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      if (!root) return;
      root.removeAttribute('data-coached');
      mark(root, 'data-coach-target', null);
      mark(root, 'data-coach-about', null);
    };
  }, [boardRef]);

  if (!line) return null;

  const dismiss = (e) => {
    // A keyboard press would leave the focus on a button that is about to go.
    if (e.detail === 0) {
      FOCUS_NEXT.flatMap((at) => [...(boardRef.current?.querySelectorAll(at) ?? [])]).some((el) => {
        el.focus(); // does nothing on one this width hides
        return document.activeElement === el;
      });
    }
    sendCoachAway();
    onAway();
    toast(COACH_AWAY);
  };

  return (
    <div
      data-coach={shown.id}
      data-opening={table.mulligan ? '' : undefined}
      className="coach-bar mx-3 flex shrink-0 items-center gap-2 rounded-xl bg-night-950/95 pl-2.5 ring-1 ring-brass-300/40 sm:mx-6"
    >
      <Lightbulb className="h-4 w-4 shrink-0 text-brass-300" aria-hidden="true" />
      <div className="coach-words min-w-0 flex-1 md:flex md:flex-wrap md:items-baseline md:gap-x-3">
        <p role="status" data-coach-say="" className="text-xs font-semibold leading-[1.0625rem] text-plush-100 sm:text-sm sm:leading-5">
          {line.say}
        </p>
        {line.aside && (
          <p data-coach-aside={line.aside.voice} className="truncate text-[11px] leading-4 text-plush-300 sm:text-xs">
            {line.aside.voice === 'chuck' ? <><span className="font-bold text-brass-200">Chuck: </span>{line.aside.text}</> : <i>{line.aside.text}</i>}
          </p>
        )}
      </div>
      <button
        type="button"
        aria-label="Send the coach home for good"
        title="No more tips"
        className={`btn-glass grid h-11 w-11 shrink-0 place-items-center self-center rounded-xl mr-0.5 ${FOCUS_OUTLINE}`}
        onKeyDown={ignoreKeyRepeat}
        onClick={dismiss}
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
};

export default Coach;
