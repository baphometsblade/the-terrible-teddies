// A tab the house runs beside the season pass. Reaching the level is the
// whole rule. Coins and ordinary packs only.

export const LEVEL_TRACK = Object.freeze([
  { level: 2, coins: 40, packs: 0, line: 'You stayed for a second. Most only manage the one.' },
  { level: 3, coins: 0, packs: 1, line: 'A pack, for getting your trousers off without putting the pint down.' },
  { level: 5, coins: 80, packs: 0, line: 'The bouncer has stopped frisking you. He misses it.' },
  { level: 8, coins: 0, packs: 1, line: 'You have a tab now. One column is just noise complaints.' },
  { level: 10, coins: 150, packs: 0, line: 'Third-date money. Wear the good underwear.' },
  { level: 15, coins: 0, packs: 2, line: 'Two packs. Hide one from whoever is in your bed.' },
  { level: 20, coins: 250, packs: 0, line: 'Your usual, already poured. Your other usual, already upstairs.' },
  { level: 25, coins: 400, packs: 1, line: 'Too old for this, and still the last one out of the hot tub.' },
  { level: 35, coins: 0, packs: 2, line: 'The top shelf. Someone has to hold the ladder, and they always look up.' },
  { level: 50, coins: 800, packs: 1, line: 'The headboard went through the wall. The plasterer asked to shake your hand.' },
].map((row) => Object.freeze(row)));

export const levelMark = (level) => `level_${level}`;

export const trackRow = (level) => LEVEL_TRACK.find((row) => row.level === level) || null;
