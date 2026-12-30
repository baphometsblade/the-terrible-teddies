import { useLayoutEffect, useRef } from 'react';
import { bearSlot, rectOf } from './slots';

// The needle and thread between a bear and whoever it is about to hit. It
// starts at the picked bear, and its needle rests on the target the player is
// on (`aim`: a card's id, or 'face' for Chuck himself) or follows the mouse
// between them. A finger that taps goes straight to its target, so there it is
// seen only while a bear is being dragged.
//
// Decoration, drawn by hand rather than by React: it follows a pointer. The
// prompt on the centre line says what the blow will do, in words.
const spot = (el, box, at) => {
  const r = rectOf(el);
  return { x: r.left + r.width / 2 - box.left, y: r.top + r.height * at - box.top };
};

const AimThread = ({ boardRef, from, aim, pointer }) => {
  const svgRef = useRef(null);
  useLayoutEffect(() => {
    const svg = svgRef.current;
    const board = boardRef.current;
    if (!svg || !board) return undefined;
    let raf = 0;
    const place = () => {
      raf = 0;
      const box = svg.getBoundingClientRect();
      const bear = bearSlot(board, from);
      const mark = aim === 'face'
        ? board.querySelector('[data-hero="opponent"]')
        : aim != null && bearSlot(board, aim);
      const p = pointer.current;
      const end = mark
        ? spot(mark, box, 0.5)
        : p && (p.type === 'mouse' || p.dragging) ? { x: p.x - box.left, y: p.y - box.top } : null;
      if (!bear || !end) { svg.dataset.idle = ''; return; }
      const start = spot(bear, box, 0.14);
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const far = Math.hypot(dx, dy);
      // Still over the bear it came from: nothing to point at yet.
      if (far < 40) { svg.dataset.idle = ''; return; }
      delete svg.dataset.idle;
      // The bow leans to the outside, so the thread clears the bears between.
      const lean = (dx >= 0 ? -1 : 1) * Math.min(70, far * 0.2);
      const bend = { x: start.x + dx / 2 + (-dy / far) * lean, y: start.y + dy / 2 + (dx / far) * lean };
      const line = `M${start.x} ${start.y}Q${bend.x} ${bend.y} ${end.x} ${end.y}`;
      for (const path of svg.querySelectorAll('path[data-thread]')) path.setAttribute('d', line);
      const turn = Math.atan2(end.y - bend.y, end.x - bend.x) * (180 / Math.PI);
      svg.querySelector('[data-needle]').setAttribute('transform', `translate(${end.x} ${end.y}) rotate(${turn})`);
      svg.querySelector('[data-knot]').setAttribute('transform', `translate(${start.x} ${start.y})`);
    };
    const queue = () => { raf ||= requestAnimationFrame(place); };
    const onMove = (e) => {
      if (e.pointerType === 'mouse') pointer.current = { ...pointer.current, x: e.clientX, y: e.clientY, type: 'mouse' };
      queue();
    };
    place();
    document.addEventListener('pointermove', onMove);
    // A finger that lifts takes the thread with it.
    document.addEventListener('pointerup', queue);
    document.addEventListener('pointercancel', queue);
    window.addEventListener('resize', queue);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', queue);
      document.removeEventListener('pointercancel', queue);
      window.removeEventListener('resize', queue);
    };
  }, [boardRef, from, aim, pointer]);

  return (
    <svg ref={svgRef} className="aim-thread" data-aim-thread="" data-idle="" data-on={aim != null || undefined} aria-hidden="true">
      <path data-thread="" className="aim-shade" />
      <path data-thread="" className="aim-line" />
      <circle data-knot="" r="5" className="aim-knot" />
      <g data-needle="">
        <path className="aim-needle" d="M8 0 L-20 -3.4 Q-27 -3.4 -27 0 Q-27 3.4 -20 3.4 Z" />
        <ellipse className="aim-eye" cx="-21" cy="0" rx="3.4" ry="1.3" />
      </g>
    </svg>
  );
};

export default AimThread;
