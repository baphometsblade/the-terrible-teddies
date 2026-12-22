// First wave rebuilt from the archived Studio and Mania cards.
// Every card is an action, trap, or special the engine already plays.
// Guard Cub is not here: the archive keeps that one on purpose.
// Ids are prefixed so a parallel set cannot take the same one. The ladder
// still stores integers, so each card carries a ladderId in the open range
// above 200. Every bear here is a grown adult.

const plate = (id) => ({ art: `/cards/${id}.webp`, artThumb: `/cards/thumbs/${id}.webp` });

export const LEGACY_WAVE_CARDS = [
  { id: 'lg-cuddle', ladderId: 201, ...plate('lg-cuddle'), name: 'Counterfeit Cuddle', attack: 0, defense: 0, type: 'trap', cost: 2, effect: 'damage', amount: 3, rarity: 'common', description: "That new arrival seems... familiar. And awfully cheap. Send it back from whence it came." },
  { id: 'lg-betrayal', ladderId: 202, ...plate('lg-betrayal'), name: 'Sudden Betrayal', attack: 0, defense: 0, type: 'trap', cost: 3, effect: 'damage', amount: 4, rarity: 'uncommon', description: 'The attack was swift, but the knife in the back was swifter. A classic tale of ambition.' },
  { id: 'lg-photo', ladderId: 203, ...plate('lg-photo'), name: 'Embarrassing Photo', attack: 0, defense: 0, type: 'trap', cost: 2, effect: 'damage', amount: 3, rarity: 'common', description: "A picture is worth a thousand words. This one mostly says 'blackmail'." },
  { id: 'lg-butler', ladderId: 204, ...plate('lg-butler'), name: 'Butler Bear', attack: 2, defense: 1, type: 'action', cost: 1, ability: 'none', rarity: 'common', description: "He's seen things. Unspeakable things. And he keeps the silverware polished." },
  { id: 'lg-pillow', ladderId: 205, ...plate('lg-pillow'), name: 'Pillow Biter', attack: 2, defense: 3, type: 'action', cost: 2, ability: 'none', rarity: 'common', description: "Don't let the name fool you. He's just very passionate about interior design." },
  { id: 'lg-gossip', ladderId: 206, ...plate('lg-gossip'), name: 'Gossip-Monger', attack: 2, defense: 1, type: 'action', cost: 2, ability: 'none', rarity: 'common', description: "He knows everyone's dirty little secrets. For a price." },
  { id: 'lg-duke', ladderId: 207, ...plate('lg-duke'), name: 'Debaucherous Duke', attack: 3, defense: 4, type: 'action', cost: 3, ability: 'none', rarity: 'uncommon', description: 'His parties are legendary. The cleanup, however, is a matter of state security.' },
  { id: 'lg-assassin', ladderId: 208, ...plate('lg-assassin'), name: 'Seductive Assassin', attack: 3, defense: 1, type: 'action', cost: 3, ability: 'stealth', rarity: 'rare', description: "You'll never see her coming, but you'll definitely know she's been there." },
  { id: 'lg-bodyguard', ladderId: 209, ...plate('lg-bodyguard'), name: 'Fluffy Bodyguard', attack: 2, defense: 5, type: 'action', cost: 4, ability: 'taunt', rarity: 'rare', description: "His only purpose is to absorb... punishment. He's very good at it." },
  { id: 'lg-knight', ladderId: 210, ...plate('lg-knight'), name: 'Knight of the Boudoir', attack: 4, defense: 3, type: 'action', cost: 4, ability: 'rush', rarity: 'rare', description: "He's always ready for action. Always." },
  { id: 'lg-viscount', ladderId: 211, ...plate('lg-viscount'), name: 'Vampiric Viscount', attack: 3, defense: 2, type: 'action', cost: 4, ability: 'tab', rarity: 'rare', description: "He has a thirst that can't be quenched. And a penchant for velvet." },
  { id: 'lg-baron', ladderId: 212, ...plate('lg-baron'), name: 'Armored Baron', attack: 3, defense: 6, type: 'action', cost: 5, ability: 'shield', rarity: 'epic', description: 'He comes prepared for any... engagement.' },
  { id: 'lg-consort', ladderId: 213, ...plate('lg-consort'), name: 'The Consort', attack: 4, defense: 4, type: 'action', cost: 5, ability: 'pour', rarity: 'epic', description: 'Provides comfort and support. And a very generous allowance.' },
  { id: 'lg-veteran', ladderId: 214, ...plate('lg-veteran'), name: 'War-Bear Veteran', attack: 7, defense: 5, type: 'action', cost: 6, ability: 'none', rarity: 'epic', description: "He fought in the Great Fluff War. He's seen things you wouldn't believe." },
  { id: 'lg-lord', ladderId: 215, ...plate('lg-lord'), name: 'Lord of Indulgence', attack: 6, defense: 8, type: 'action', cost: 7, ability: 'none', rarity: 'legendary', description: 'His desires are as vast as his fortune.' },
  { id: 'lg-wretch', ladderId: 216, ...plate('lg-wretch'), name: 'Whispering Wretch', attack: 3, defense: 2, type: 'action', cost: 3, ability: 'stealth', rarity: 'uncommon', description: 'Even in disgrace, his whispers sow discord from the discard pile.' },
  { id: 'lg-stiff', ladderId: 217, ...plate('lg-stiff'), name: 'A Stiff Drink', attack: 0, defense: 0, type: 'special', cost: 1, effect: 'draw', amount: 2, rarity: 'common', description: 'Sometimes, one must fortify the spirit before the debauchery.' },
  { id: 'lg-remark', ladderId: 218, ...plate('lg-remark'), name: 'A Pointed Remark', attack: 0, defense: 0, type: 'trap', cost: 2, effect: 'damage', amount: 3, rarity: 'uncommon', description: "Words can hurt more than swords. Especially when they're true." },
  { id: 'lg-hush', ladderId: 219, ...plate('lg-hush'), name: 'Hush Money', attack: 0, defense: 0, type: 'special', cost: 3, effect: 'cutOff', amount: 2, rarity: 'rare', description: "Every bear has a price. It's usually not very high." },
  { id: 'lg-affair', ladderId: 220, ...plate('lg-affair'), name: 'An Illicit Affair', attack: 0, defense: 0, type: 'trap', cost: 4, effect: 'damage', amount: 5, rarity: 'rare', description: 'Thrilling, dangerous, and utterly worth it.' },
  { id: 'lg-nap', ladderId: 221, ...plate('lg-nap'), name: 'Restorative Nap', attack: 0, defense: 0, type: 'special', cost: 2, effect: 'heal', amount: 3, rarity: 'common', description: 'One must be well-rested for a night of scandal.' },
  { id: 'lg-blast', ladderId: 222, ...plate('lg-blast'), name: 'Total Annihilation', attack: 0, defense: 0, type: 'trap', cost: 6, effect: 'damage', amount: 6, rarity: 'epic', description: 'Some situations require a... permanent solution.' },
  { id: 'lg-seducer', ladderId: 223, ...plate('lg-seducer'), name: 'Fluffy Seducer', attack: 7, defense: 5, type: 'action', cost: 5, ability: 'smitten', rarity: 'rare', description: 'So soft and inviting, one touch will have you begging to stroke more than just its fur.' },
  { id: 'lg-dominator', ladderId: 224, ...plate('lg-dominator'), name: 'Velvet Dominator', attack: 9, defense: 4, type: 'action', cost: 6, ability: 'piercing', rarity: 'epic', description: 'Knows exactly how to handle you. Velvet on the outside, steel on the inside, just how you like it.' },
  { id: 'lg-honey', ladderId: 225, ...plate('lg-honey'), name: 'Honey Dripper', attack: 6, defense: 7, type: 'action', cost: 5, ability: 'hungover', rarity: 'uncommon', description: "Honey isn't the only sweet thing this bear drips. Each sticky drop will leave you craving more." },
];

const BY_LADDER = new Map(LEGACY_WAVE_CARDS.map((card) => [card.ladderId, card.id]));

/** Integer the ladder can store, or the id unchanged when it already is one. */
export const toLadderId = (id) => LEGACY_WAVE_CARDS.find((card) => card.id === id)?.ladderId ?? id;

/** Catalog id for a ladder integer, or the value unchanged. */
export const fromLadderId = (id) => BY_LADDER.get(id) ?? id;
