// Chuck's named regulars and the difficulty table. No catalog import: the
// reward verifier and the board both read this, and the verifier must not
// pull the game store (or the Supabase client) into the edge function.

import { liveDifficultyConfig } from '../lib/houseEngine.js';

export const OPPONENT_GOONS = [
  { id: 101, name: "Repo Ted", attack: 3, defense: 2, type: 'action', cost: 2, ability: 'none', rarity: 'common', description: "Repossesses cars, couches and, once, a wedding ring. He waited for the vows to finish." },
  { id: 102, name: "Loan-Shark Larry", attack: 2, defense: 3, type: 'action', cost: 2, ability: 'taunt', rarity: 'common', description: "Four percent a week. Your wife says the interest is mutual." },
  { id: 103, name: "Off-the-Grid Greg", attack: 4, defense: 2, type: 'action', cost: 3, ability: 'piercing', rarity: 'rare', description: "Knows what the government put in the lube. Has a map, a hat and no girlfriend." },
  { id: 104, name: "Unhinged Cuddles", attack: 3, defense: 3, type: 'action', cost: 3, ability: 'fury', rarity: 'epic', description: "Smiles when it hurts. Asks for it harder when it doesn't." },
  { id: 105, name: "Whiskey Whiskers", attack: 2, defense: 2, type: 'action', cost: 2, ability: 'none', rarity: 'common', description: "Nursing one whiskey since 1974. The moustache still smells of a barmaid from 1975." },
  { id: 106, name: "Landlord Lucifur", attack: 4, defense: 4, type: 'action', cost: 4, ability: 'shield', rarity: 'legendary', description: "Rent's due. Souls accepted. The walls are thin and he has started giving notes." },
  { id: 108, name: "Void Where Prohibited", attack: 5, defense: 3, type: 'action', cost: 4, ability: 'piercing', rarity: 'epic', description: "Terms and conditions apply. Clause six is a position. Initial here, here and lower." },
].map((card) => Object.freeze({ ...card }));

export const OPPONENT_DECK_SIZE = 8;

// Difficulty shapes the draw, not just the stat mods.
// goonCount: how many named regulars make the cut.
// rarities: the band the catalog fill is drawn from.
// attackMod/defenseMod/healthMod: the per-difficulty deltas.
// This is the live house engine's table. The numbers earlier versions dealt
// under (a ticket with no engine field is version 1) stay in houseEngine.js.

export const DIFFICULTY_CONFIG = liveDifficultyConfig();

export const OPPONENT_HEALTH_MOD_BY_DIFFICULTY = Object.fromEntries(
  Object.entries(DIFFICULTY_CONFIG).map(([k, v]) => [k, v.healthMod]),
);

export const CREW_NAMES = Object.freeze([
  "the Chuck Shift",
  "the Last-Call Crew",
  "the Dumpster Cartel",
  "the Repo Regulars",
  "the Alley Syndicate",
  "the Tab-Skippers",
  "the Bail-Jump Bunch",
  "the Barfly Mafia",
  "the Closing-Time Gang",
  "the Sunday Scaries",
  "the Drunk-Uncle Militia",
  "the Two-Drink Minimum",
  "the Overserved",
  "the 3 a.m. Philosophers",
  "the Dry-January Defectors",
  "the Karaoke Casualties",
  "the Wrong-Number Wingmen",
  "the Bad-Tippers' Union",
  "the Hair-of-the-Dog Posse",
  "the Regrettable Tattoo Club",
  "the Tequila Tribunal",
  "the Cab-Fare Dodgers",
  "the Free-Pretzel Mob",
  "the Walk-of-Shame Brigade",
  "the Little-Black-Book Gang",
  "the Sloppy-Seconds Club",
  "the Third-Date Regrets",
  "the Booty-Call Bureau",
]);
