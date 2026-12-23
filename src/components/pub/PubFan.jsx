import TeddyCard from '../TeddyCard';
import { CARD_H, CARD_W } from './pubTable';
import { useBox } from './pubKit';

const TURN = 2.4; // degrees between one card and the next
const DIP = 1.3; // how much the ends hang below the middle

/** Smaller cards in a narrow box, so that the ends keep their corners. */
export const fanZoom = (w) => Math.round(Math.min(1.15, Math.max(0.72, w / 390)) * 100) / 100;

/** Where card `i` of `n` sits in a fan `w` wide: offset, tilt and drop, in pixels. */
export const fanSpot = (i, n, w, card) => {
  const mid = (n - 1) / 2;
  const step = n > 1 ? Math.min(card * 0.72, Math.max(0, (w - card)) / (n - 1)) : 0;
  const away = i - mid;
  return { x: away * step, tilt: away * TURN, drop: away * away * DIP };
};

/**
 * A deck held open like a hand, cheapest on the left. Decoration: the caller
 * says in words what is in it.
 */
export default function PubFan({ cards, loading = 'lazy' }) {
  const [ref, box] = useBox();
  const n = cards.length;
  const w = box.w || 300;
  const zoom = fanZoom(w);
  const card = CARD_W * zoom;
  // The end cards lean outwards from the foot, so the fan stops short of the
  // box by what their top corners reach past it.
  const reach = Math.sin((((n - 1) / 2) * TURN * Math.PI) / 180) * CARD_H * zoom;
  const inner = Math.max(card, w - 2 * reach - 8);
  const drop = n ? fanSpot(0, n, inner, card).drop : 0;
  return (
    <div ref={ref} aria-hidden="true" className="relative w-full" style={{ height: CARD_H * zoom + drop + 14 }}>
      {cards.map((row, i) => {
        const spot = fanSpot(i, n, inner, card);
        return (
          <div
            key={`${row.id}-${i}`}
            className="absolute left-1/2 top-2"
            style={{
              width: card,
              height: CARD_H * zoom,
              marginLeft: -card / 2,
              transform: `translate(${spot.x}px, ${spot.drop}px) rotate(${spot.tilt}deg)`,
              transformOrigin: '50% 100%',
            }}
          >
            <div className="h-36 w-24 transition-transform duration-150 hover:-translate-y-2" style={{ zoom }}>
              <TeddyCard teddy={row} lift={false} wearRing={false} artLoading={loading} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
