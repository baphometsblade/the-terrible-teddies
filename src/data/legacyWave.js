// First wave rebuilt from the archived Studio and Mania cards.
// Every card is an action, trap, or special the engine already plays.
// Guard Cub is not here: the archive keeps that one on purpose.
// Twelve more of the wave are written but wait for a better picture. They live
// in art/held/legacy-wave.json with what is wrong with each, and their ladder
// ids stay reserved so a card keeps its number when it comes back.
// Ids are prefixed so a parallel set cannot take the same one. The ladder
// still stores integers, so each card carries a ladderId in the open range
// above 200. Every bear here is a grown adult.

const plate = (id) => ({ art: `/cards/${id}.webp`, artThumb: `/cards/thumbs/${id}.webp` });

export const LEGACY_WAVE_CARDS = [
  { id: 'lg-cuddle', ladderId: 201, ...plate('lg-cuddle'), name: 'Counterfeit Cuddle', attack: 0, defense: 0, type: 'trap', cost: 2, effect: 'damage', amount: 3, rarity: 'common', description: "Looks like love, feels like love, sheds in the bed. Only the rash is genuine." },
  { id: 'lg-betrayal', ladderId: 202, ...plate('lg-betrayal'), name: 'Sudden Betrayal', attack: 0, defense: 0, type: 'trap', cost: 3, effect: 'damage', amount: 4, rarity: 'uncommon', description: "You turned your back for one drink. The knife had been buying you rounds all night." },
  { id: 'lg-butler', ladderId: 204, ...plate('lg-butler'), name: 'Butler Bear', attack: 2, defense: 1, type: 'action', cost: 1, ability: 'none', rarity: 'common', description: "Knocks twice, warms the oil, forgets what he saw. Silver is not all he polishes." },
  { id: 'lg-duke', ladderId: 207, ...plate('lg-duke'), name: 'Debaucherous Duke', attack: 3, defense: 4, type: 'action', cost: 3, ability: 'none', rarity: 'uncommon', description: "Seven courses, four guests, one bed. The carpet was buried with full honours." },
  { id: 'lg-bodyguard', ladderId: 209, ...plate('lg-bodyguard'), name: 'Fluffy Bodyguard', attack: 2, defense: 5, type: 'action', cost: 4, ability: 'taunt', rarity: 'rare', description: "Hit him first. He asked nicely, he signed the form, and he brought his own paddle." },
  { id: 'lg-knight', ladderId: 210, ...plate('lg-knight'), name: 'Knight of the Boudoir', attack: 2, defense: 3, type: 'action', cost: 4, ability: 'rush', rarity: 'epic', description: "Arrives with his lance up. Bodies first. He gets to the face when he is good and ready." },
  { id: 'lg-consort', ladderId: 213, ...plate('lg-consort'), name: 'The Consort', attack: 4, defense: 4, type: 'action', cost: 5, ability: 'pour', rarity: 'epic', description: "Whatever makes you feel better, he makes it last longer. By the hour, and worth it." },
  { id: 'lg-lord', ladderId: 215, ...plate('lg-lord'), name: 'Lord of Indulgence', attack: 6, defense: 7, type: 'action', cost: 7, ability: 'none', rarity: 'legendary', description: "Grapes peeled, belt undone, three at his feet. He has not stood up since the coronation." },
  { id: 'lg-wretch', ladderId: 216, ...plate('lg-wretch'), name: 'Whispering Wretch', attack: 2, defense: 3, type: 'action', cost: 3, ability: 'stealth', rarity: 'uncommon', description: "You hear the filth before you see the bear. It is very specific, and you lean in." },
  { id: 'lg-stiff', ladderId: 217, ...plate('lg-stiff'), name: 'A Stiff Drink', attack: 0, defense: 0, type: 'special', cost: 2, effect: 'draw', amount: 2, rarity: 'common', description: "Goes down hard, comes up twice. Draw two and hold on to the rail." },
  { id: 'lg-remark', ladderId: 218, ...plate('lg-remark'), name: 'A Pointed Remark', attack: 0, defense: 0, type: 'trap', cost: 2, effect: 'damage', amount: 3, rarity: 'uncommon', description: "'Is it in yet?' Four words. Nobody at the bar has recovered." },
  { id: 'lg-hush', ladderId: 219, ...plate('lg-hush'), name: 'Hush Money', attack: 0, defense: 0, type: 'special', cost: 3, effect: 'cutOff', amount: 2, rarity: 'rare', description: "Paid to keep his mouth shut. Two regulars were very disappointed." },
  { id: 'lg-dominator', ladderId: 224, ...plate('lg-dominator'), name: 'Velvet Dominator', attack: 9, defense: 4, type: 'action', cost: 6, ability: 'piercing', rarity: 'epic', description: 'Knows exactly how to handle you. Velvet on the outside, steel on the inside, just how you like it.' },
];

/**
 * What a page sends with its deal request to say it has these cards. A tab
 * opened before the wave shipped does not send it, and cannot draw them.
 */
export const LEGACY_WAVE = 'lg';

const LEGACY_WAVE_IDS = new Set(LEGACY_WAVE_CARDS.map((card) => card.id));

/** Whether a page carrying `waves` can draw this card. */
export const pageHasCard = (waves, id) => !LEGACY_WAVE_IDS.has(id) || (Array.isArray(waves) && waves.includes(LEGACY_WAVE));

const BY_LADDER = new Map(LEGACY_WAVE_CARDS.map((card) => [card.ladderId, card.id]));

/** Integer the ladder can store, or the id unchanged when it already is one. */
export const toLadderId = (id) => LEGACY_WAVE_CARDS.find((card) => card.id === id)?.ladderId ?? id;

/** Catalog id for a ladder integer, or the value unchanged. */
export const fromLadderId = (id) => BY_LADDER.get(id) ?? id;
