// Chuck's named regulars and the difficulty table. No catalog import: the
// reward verifier and the board both read this, and the verifier must not
// pull the game store (or the Supabase client) into the edge function.

export const OPPONENT_GOONS = [
  { id: 101, name: "Repo Ted", attack: 3, defense: 2, type: 'action', cost: 2, ability: 'none', rarity: 'common', description: "Repossesses cars, couches and, once, a wedding cake. Mid-reception." },
  { id: 102, name: "Loan-Shark Larry", attack: 2, defense: 3, type: 'action', cost: 2, ability: 'taunt', rarity: 'common', description: "Four percent a week. The gold tooth is also collateral." },
  { id: 103, name: "Off-the-Grid Greg", attack: 4, defense: 2, type: 'action', cost: 3, ability: 'piercing', rarity: 'rare', description: "Knows who's behind everything. Is wrong about who. Has a map." },
  { id: 104, name: "Unhinged Cuddles", attack: 3, defense: 3, type: 'action', cost: 3, ability: 'fury', rarity: 'epic', description: "Smiles when it hurts. Smiles when it doesn't. The padded room has his name on it." },
  { id: 105, name: "Whiskey Whiskers", attack: 2, defense: 2, type: 'action', cost: 2, ability: 'none', rarity: 'common', description: "Nursing the same drink since before the jukebox had songs." },
  { id: 106, name: "Landlord Lucifur", attack: 4, defense: 4, type: 'action', cost: 4, ability: 'shield', rarity: 'legendary', description: "Rent's due. Souls accepted. No pets, no exceptions, no mercy." },
  { id: 108, name: "Void Where Prohibited", attack: 5, defense: 3, type: 'action', cost: 4, ability: 'piercing', rarity: 'epic', description: "Terms and conditions apply. Nobody has ever read them. He's in all of them." },
].map((card) => Object.freeze({ ...card }));

export const OPPONENT_DECK_SIZE = 8;

// Difficulty shapes the draw, not just the stat mods.
// goonCount: how many named regulars make the cut.
// rarities: the band the catalog fill is drawn from.
// attackMod/defenseMod/healthMod: the original per-difficulty deltas.
export const DIFFICULTY_CONFIG = Object.freeze({
  easy: Object.freeze({ goonCount: 5, rarities: Object.freeze(['common', 'uncommon']), attackMod: -1, defenseMod: -1, healthMod: -5 }),
  normal: Object.freeze({ goonCount: 4, rarities: Object.freeze(['common', 'uncommon', 'rare']), attackMod: 0, defenseMod: 0, healthMod: 0 }),
  hard: Object.freeze({ goonCount: 2, rarities: Object.freeze(['rare', 'epic', 'legendary']), attackMod: 1, defenseMod: 1, healthMod: 5 }),
});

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
