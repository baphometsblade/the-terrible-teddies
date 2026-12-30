// Whose face hangs on each side of the battle board.
//
// Every hero is a crop of a painted card (HeroPlate.jsx draws it): the middle
// of the picture's width, an eighth of the way down. FACE_ON lists the cards
// whose painting puts one bear's face there, looked at one by one at the size
// they are drawn. A card with two bears in it, a prop, or a head near the top
// edge is left out, because the crop would be half an ear. A card added later
// is simply not picked until somebody has looked at it and put it here.
import { pictureIsOut } from '@/data/picturesOut';

/** Chuck's own portrait, over his bar. */
export const CHUCK_FACE = 'ck-chuck';

export const FACE_ON = Object.freeze([
  '1', '2', '3', '5', '6', '7', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18',
  '20', '22', '24', '25', '26', '50', '51', '52', '54', '55', '56', '57', '58', '59',
  '60', '61', '62', '63', '64', '66', '67', '68', '69', '70', '79', '81', '82', '83', '84',
  '86', '87', '88', '92', '94', '95', '98', '99',
  'hd-bree', 'hd-bride', 'hd-luxe', 'hd-petra', 'hd-sash', 'hd-shot', 'hd-veil',
  'ma-2', 'ma-4', 'ma-6', 'ma-7', 'ma-10', 'xm-holly', 'xm-santa', 'xm-secret',
]);

const HAS_FACE = new Set([CHUCK_FACE, ...FACE_ON]);
const RANK = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4 };

/** Whether this card's picture can stand in as a hero's portrait today. */
export const canPose = (id) => HAS_FACE.has(String(id)) && !pictureIsOut(id);

/**
 * The bear that speaks for a deck: its rarest one with a face, then its
 * dearest, then the first in the deck's own order. The starter's own Ted when
 * nobody in the deck can pose.
 */
export function captainOf(cards) {
  let best = null;
  for (const card of cards || []) {
    if (!card || !canPose(card.id)) continue;
    const rank = (RANK[card.rarity] ?? 0) * 100 + (card.cost ?? 0);
    if (!best || rank > best.rank) best = { id: String(card.id), rank };
  }
  return best?.id ?? '1';
}

/**
 * A ladder rival's face. Picked from their name alone, so the same rival looks
 * the same every night, and it says nothing about what is in their deck.
 */
export function rivalFace(name) {
  const faces = FACE_ON.filter(canPose);
  let hash = 7;
  for (const ch of String(name || '')) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return faces[hash % faces.length];
}
