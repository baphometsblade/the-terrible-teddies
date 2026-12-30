import { abilityLabel } from '@/lib/abilities';
import { moveFor } from '@/lib/moves';
import { moveTag } from '@/lib/moveWords';

// One match for the collection and the deck builder. A blank query matches
// everything. The set id is the expansion (`chuck`), not the rarity. An
// ability answers to the name the card prints ("Catcall") as well as to the
// engine's word for it, which is what the rules text says. A bear answers to its
// own move as well, by its name and by the tag beside it ("Activated, 2
// energy"). The book of moves comes with this file, so it is for the lazy
// screens only and never for the menu.

// A phone's keyboard types a curly apostrophe where the names have a straight
// one.
const plain = (text) => text.toLowerCase().replace(/[\u2018\u2019]/g, "'");

export const cardMatchesQuery = (card, query) => {
  const q = plain(String(query || '').trim());
  if (!q) return true;
  const move = moveFor(card);
  const hay = [card?.name, card?.description, card?.ability, abilityLabel(card?.ability), card?.effect, card?.rarity, card?.type, card?.set, move?.name, moveTag(move)]
    .filter(Boolean)
    .join(' ');
  return plain(hay).includes(q);
};
