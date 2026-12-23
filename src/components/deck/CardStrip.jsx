import { ArtOrEmoji } from '@/components/TeddyCard';
import { RARITY, RARITY_METAL } from '@/lib/rarity';

/**
 * A deck at a glance: one small portrait a card, in its frame's metal. A
 * picture of what the words beside it say, so it is aria-hidden. `dimmed` is
 * the ids a player has not got.
 */
const CardStrip = ({ cards, dimmed, className = 'grid-cols-10' }) => (
  <span aria-hidden="true" data-card-strip="" className={`grid gap-[3px] ${className}`}>
    {cards.map((card, i) => (
      <span
        key={`${card.id}-${i}`}
        className={`block rounded-[5px] p-px ${dimmed?.has(card.id) ? 'opacity-35 grayscale' : ''}`}
        style={{ background: RARITY_METAL[card.rarity] }}
      >
        <span className={`relative grid aspect-[3/4] w-full place-items-center overflow-hidden rounded-[4px] bg-gradient-to-b ${RARITY[card.rarity].bg}`}>
          <ArtOrEmoji teddy={card} sizes="48px" emojiClassName="text-xs" imgClassName="absolute inset-0 h-full w-full object-cover" />
        </span>
      </span>
    ))}
  </span>
);

export default CardStrip;
