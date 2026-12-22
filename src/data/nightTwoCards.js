// The second night. Hungover sits out the turn after a swing. Smitten hits
// harder with company. Blackout picks its own bear. A shared tribe (regular,
// staff, ex) is worth +1 attack once a mate is on the table.
// Every one of them is a grown regular.

export const NIGHT_TWO_CARDS = [
  { id: 22, name: 'Hungover Hank', attack: 3, defense: 3, type: 'action', cost: 3, ability: 'hungover', tribe: 'regular', rarity: 'uncommon', description: 'Good for one swing. After that he lies there and lets you do the work.' },
  { id: 23, name: 'Morning-After May', attack: 4, defense: 3, type: 'action', cost: 4, ability: 'hungover', tribe: 'ex', rarity: 'rare', description: 'Spectacular for one round. Then she needs the curtains and a lie.' },
  { id: 24, name: 'Smitten Sid', attack: 2, defense: 2, type: 'action', cost: 2, ability: 'smitten', tribe: 'regular', rarity: 'common', description: "Can't get it up alone. With an audience, you can't get him to put it away." },
  { id: 25, name: 'Crush Cora', attack: 2, defense: 2, type: 'action', cost: 3, ability: 'smitten', tribe: 'staff', rarity: 'uncommon', description: 'She hits harder when someone is watching. She always finds someone.' },
  { id: 26, name: 'Blackout Bea', attack: 3, defense: 2, type: 'action', cost: 3, ability: 'blackout', tribe: 'staff', rarity: 'rare', description: 'Blindfold on, finger out. Whoever she lands on is having a very long night.' },
  { id: 27, name: 'Lights-Out Lou', attack: 4, defense: 3, type: 'action', cost: 4, ability: 'blackout', tribe: 'ex', rarity: 'epic', description: "Six gins, lights off, fists out. He'll apologise to whichever of you wakes up first." },
];
