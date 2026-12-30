import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import TeddyCard from '../TeddyCard';
import { describeCard } from '@/lib/abilities';
import { pressable } from '@/lib/a11y';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { describeMove, moveFace } from '@/lib/moveWords';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { BTN, useBox } from './pubKit';
import { MULLIGAN, swapLabel } from './pubLines';
import { CARD_H, CARD_W, dress } from './pubTable';

const COSTLY = 4;
const GAP = 8;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 1.7;

// What a second row costs. Cards in a line read as a hand, so another row has
// to buy a card noticeably larger, and three rows with one bear left over never do.
const ROW_COST = 0.85;

/** How large a hand can be in a box, and in rows of how many. */
export const mulliganFit = (w, h, count) => {
  if (!w || !h || !count) return { zoom: 0.8, across: 3 };
  let best = { zoom: 0, across: count, worth: 0 };
  for (let across = 1; across <= count; across += 1) {
    const rows = Math.ceil(count / across);
    const zoom = Math.min(ZOOM_MAX, (w - GAP * (across - 1)) / (across * CARD_W), (h - GAP * (rows - 1)) / (rows * CARD_H));
    const worth = zoom * ROW_COST ** (rows - 1);
    if (worth > best.worth) best = { zoom: Math.floor(zoom * 100) / 100, across, worth };
  }
  return { zoom: Math.max(ZOOM_MIN, best.zoom), across: best.across };
};

/**
 * The opening hand, laid on the felt. Each card is a switch: pressed, it goes
 * back. One button says what will happen, and it is the only one that sends.
 */
export default function PubMulligan({ hand, busy, plaque, notice, onDone }) {
  const [tossed, setTossed] = useState(() => new Set());
  const [boxRef, box] = useBox();
  const picked = hand.filter((card) => tossed.has(card.instanceId));
  const costly = hand.filter((card) => card.cost > COSTLY);
  const { zoom, across } = mulliganFit(box.w, box.h, hand.length);
  const toggle = (id) => setTossed((was) => {
    const next = new Set(was);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-pub-mulligan="">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1">
        {plaque}
        <div className="min-w-0 flex-1 basis-[11rem]">
          <h3 className="font-display text-lg font-extrabold leading-tight text-white">{MULLIGAN.title}</h3>
          <p className="text-[13px] leading-snug text-plush-100">
            {MULLIGAN.body}
            <span aria-hidden="true" className="italic text-plush-200 [@media(max-height:620px)]:hidden">{` ${MULLIGAN.aside}`}</span>
          </p>
        </div>
      </div>
      <p role="status" className={notice ? 'shrink-0 text-[13px] font-semibold leading-tight text-orange-200' : 'sr-only'}>{notice}</p>
      <div ref={boxRef} className="grid min-h-0 flex-1 basis-0 place-items-center">
        <ul
          aria-label={`Your opening hand, ${hand.length} cards`}
          className="flex flex-wrap items-center justify-center"
          style={{ gap: GAP, width: across * CARD_W * zoom + GAP * (across - 1) + 1 }}
        >
          {hand.map((raw) => {
            const card = dress(raw);
            const out = tossed.has(raw.instanceId);
            return (
              <li key={raw.instanceId} className="relative" style={{ width: CARD_W * zoom, height: CARD_H * zoom }}>
                <div
                  {...pressable(() => toggle(raw.instanceId), `Throw back ${card.name}`)}
                  aria-pressed={out}
                  aria-describedby={`pub-toss-${raw.instanceId}`}
                  className={`relative h-36 w-24 cursor-pointer rounded-[10px] transition-[box-shadow] duration-150 ${FOCUS_OUTLINE} ${out ? 'shadow-[0_0_0_3px_#fbbf24]' : ''}`}
                  style={{ zoom }}
                >
                  <div aria-hidden="true">
                    <TeddyCard
                      teddy={card}
                      lift={false}
                      dimmed={out}
                      move={moveFace(card, { playing: true })}
                      artLoading="eager"
                      artVariant={zoom > 1.1 ? 'responsive' : 'thumb'}
                    />
                  </div>
                </div>
                {out && (
                  <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 flex -translate-y-1/2 justify-center">
                    <span className="inline-flex items-center gap-1 rounded-full bg-brass-300 px-2 py-0.5 font-display text-[13px] font-extrabold text-night-950 shadow-lg shadow-black/60">
                      <RefreshCw className="h-3.5 w-3.5" strokeWidth={2.8} />
                      Back
                    </span>
                  </span>
                )}
                <span id={`pub-toss-${raw.instanceId}`} className="sr-only">{describeCard(card, { cost: card.cost, move: describeMove(card, { playing: true }) })}</span>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="flex shrink-0 flex-wrap justify-center gap-2 pb-0.5">
        <button
          type="button"
          onKeyDown={ignoreKeyRepeat}
          aria-disabled={busy || undefined}
          onClick={() => onDone(picked.map((card) => card.instanceId))}
          className={`${BTN} btn-brass min-w-[9rem]`}
        >
          {swapLabel(picked.length)}
        </button>
        {costly.length > 0 && picked.length === 0 && (
          <button type="button" onClick={() => setTossed(new Set(costly.map((card) => card.instanceId)))} className={`${BTN} btn-glass text-sm`}>
            {MULLIGAN.costly}
          </button>
        )}
      </div>
    </div>
  );
}
