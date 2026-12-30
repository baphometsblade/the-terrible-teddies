import TeddyCard from '../TeddyCard';
import FlavorLine from '../FlavorLine';
import MoveNote from '../MoveNote';
import { describeCard } from '@/lib/abilities';
import { moveOn } from '@/lib/moveStats';
import { moveFace } from '@/lib/moveWords';
import { effectiveCost } from '@/utils/battleUtils';
import { dress } from './pubTable';
import { tableWords } from './PubCard';
import { TABLE } from './pubLines';

/**
 * A card held up to the light: the picture, the rules in full and the line that
 * makes it dirty. Hidden from a screen reader, which already has these words at
 * the card itself. On a wide screen it has its own place beside the felt
 * (`docked`, and `tall` where there is height for the flavor line) and keeps
 * the last card looked at, so the pointer can leave the card and read; on a
 * phone it lies over the half of the felt the card is not on, until it is
 * tapped away. A bear's move is written out under the rest (MoveNote), so it is
 * not asked of describeCard as well.
 */
export default function PubLook({ look, view, docked = false, tall = false, hint = '', onClose }) {
  if (!look) {
    return docked ? (
      <div aria-hidden="true" className={`panel-glass grid shrink-0 ${tall ? 'min-h-[25rem]' : 'min-h-[184px]'} place-items-center rounded-2xl p-4 text-center text-sm text-plush-300`}>
        {TABLE.look}
      </div>
    ) : null;
  }
  const card = dress(look.card);
  const held = look.where === 'hand';
  const side = look.where === 'foe' ? view.opponent : view.self;
  const { attack, aura } = held ? {} : tableWords(card, side?.field || [], side?.health);
  const cost = held ? effectiveCost(look.card, view.self?.field || []) : undefined;
  // Beside the felt on a short screen the words have a column of 97px, where a
  // move ran to six lines, so there it goes under the card and across.
  const under = docked && !tall;
  const note = (
    <MoveNote
      move={moveOn(card)}
      className={tall ? 'mt-2 text-[13px] [&>p:first-child]:justify-center' : under ? 'basis-full text-xs' : 'mt-1.5 text-xs'}
    />
  );
  return (
    <div
      aria-hidden="true"
      data-pub-look=""
      onClick={onClose}
      className={docked
        ? `panel-glass flex shrink-0 items-center rounded-2xl ${tall ? 'min-h-[25rem] flex-col gap-3 p-4' : 'min-h-[184px] flex-wrap content-center gap-x-3 gap-y-2 p-3'}`
        : `dialog-panel absolute inset-x-1 z-30 flex items-center gap-3 rounded-2xl p-2.5 ${look.where === 'foe' ? 'bottom-1' : 'top-1'}`}
    >
      <div className="shrink-0" style={{ zoom: tall ? 1.35 : 0.95 }}>
        <TeddyCard
          teddy={card}
          lift={false}
          wearRing={false}
          attackDelta={held ? 0 : attack - card.attack}
          costDelta={held ? cost - card.cost : 0}
          move={moveFace(card, { playing: true })}
          artVariant={tall ? 'responsive' : 'thumb'}
          artLoading="eager"
        />
      </div>
      <div className={`min-w-0 ${tall ? 'w-full text-center' : 'flex-1'}`}>
        <p className="font-display text-base font-extrabold leading-tight text-white">{card.name}</p>
        <p className={`mt-1 leading-snug text-plush-100 ${under ? 'text-xs' : tall ? 'text-[13px]' : 'text-xs min-[360px]:text-[13px]'}`}>{describeCard(card, { attack, aura, cost })}</p>
        {!under && note}
        {tall && <FlavorLine card={card} className="mt-2 border-t border-white/10 pt-2" />}
        {hint && <p className="mt-1.5 text-[13px] font-bold text-brass-200">{hint}</p>}
      </div>
      {under && note}
    </div>
  );
}
