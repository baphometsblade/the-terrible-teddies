import { useLayoutEffect, useRef } from 'react';
import TeddyCard from '../TeddyCard';

// A hand card on its way to the table under the player's finger. It hangs a
// little above the finger, or the finger would cover the card it is holding,
// and tips the way it is being pulled. `zoom` is what the hand is drawn at.
const DragGhost = ({ card, zoom, cosmeticBorder, costDelta, pointer, over }) => {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let raf = 0;
    let last = pointer.current?.x ?? 0;
    let tilt = 0;
    const place = () => {
      raf = 0;
      const p = pointer.current;
      const box = el.parentElement.getBoundingClientRect();
      if (!p) return;
      tilt = tilt * 0.7 + Math.max(-14, Math.min(14, (p.x - last) * 1.2)) * 0.3;
      last = p.x;
      el.style.transform = `translate(${p.x - box.left}px, ${p.y - box.top}px) translate(-50%, ${p.type === 'mouse' ? '-50%' : '-72%'}) rotate(${tilt.toFixed(2)}deg)`;
    };
    const queue = () => { raf ||= requestAnimationFrame(place); };
    place();
    document.addEventListener('pointermove', queue);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('pointermove', queue);
    };
  }, [pointer]);
  return (
    <div ref={ref} data-drag-ghost={card.instanceId} data-over={over || undefined} className="drag-ghost" aria-hidden="true">
      <div style={{ zoom: zoom * 1.08 }}>
        <TeddyCard teddy={card} lift={false} cosmeticBorder={cosmeticBorder} costDelta={costDelta} artLoading="eager" />
      </div>
    </div>
  );
};

export default DragGhost;
