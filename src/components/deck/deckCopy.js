// Every word the Deck Builder's tools say. The House's voice: deadpan, no
// exclamation marks, and the joke beside the plain sentence, never in it.
// deckCopy.test.js measures each line against its slot and holds the ones that
// make a claim to the code that makes it true.

export const TOOL_LABELS = Object.freeze({
  deal: 'Deal me a deck',
  code: 'Deck code',
  fill: 'Fill the gaps',
  undo: 'Undo',
  clear: 'Clear',
  open: 'Open',
  deck: 'deck',
  never: 'Never mind',
});

// How each style picks its cards, in a plain line, and what the House makes of
// people who like it that way. Keyed by the ids in lib/deckTools.js.
export const STYLE_COPY = Object.freeze({
  fast: { tag: 'Fast', name: 'Skip Dinner', does: 'Attack before health.', joke: 'Coat still on. Nobody asked for a name.' },
  steady: { tag: 'Steady', name: 'Dinner First', does: 'Attack and health alike.', joke: 'Candles, two courses, then the stairs.' },
  stubborn: { tag: 'Stubborn', name: 'Stays for Breakfast', does: 'Health before attack.', joke: 'You said one night. It unpacked.' },
});

export const DEAL_COPY = Object.freeze({
  title: TOOL_LABELS.deal,
  kicker: 'Tell the house how you like it',
  lead: 'Dealt from the cards you own. You decide if it becomes your battle deck.',
  choice: 'Cards already in the deck',
  fresh: 'Fresh ten',
  keep: (n) => `Keep my ${n}`,
  same: 'In the builder now',
});

const cards = (n) => `${n} ${n === 1 ? 'card' : 'cards'}`;

// What just happened to the deck, beside an Undo.
export const NOTES = Object.freeze({
  dealt: (name) => `${name}, dealt. Be gentle.`,
  dealtRound: (kept, n) => `Kept your ${kept}, dealt ${n} more.`,
  dealtShort: (n) => `Dealt ${n}. That is every legal copy you own.`,
  same: 'You already have that one out.',
  filled: (n) => `${n === 1 ? '1 gap' : `${n} gaps`} filled. Nobody you picked was touched.`,
  noneLeft: 'You own no more legal copies to deal.',
  cleared: 'Cleared. Undo if you miss them already.',
  loaded: (name) => `"${name}" is in the builder.`,
  pasted: (n) => `Their deck, your hands. ${cards(n)} in.`,
  pastedFilled: (theirs, yours) => `${theirs} of theirs, ${yours} of yours. A mixed party.`,
  undone: 'Put back the way it was.',
  // A card pressed while the deck is full, and the swap that lets it in.
  waiting: (name) => `Take one out for ${name}.`,
  swapped: (name) => `${name} in, one out.`,
});

// Rules, so plain. `turn` and the counts come from deckTools' deckWarnings.
// "On a normal night" because a house rule or a nightly twist can hand out an
// extra energy.
export const WARNINGS = Object.freeze({
  noBears: () => 'No bears. Nothing in here can attack.',
  fewBears: ({ count }) => `Only ${count} ${count === 1 ? 'bear' : 'bears'}. Traps and specials can't attack.`,
  slowStart: ({ turn }) => `On a normal night, nothing in here can be played before turn ${turn}.`,
  fewOpeners: ({ count }) => `On a normal night, only ${cards(count)} here can be played on turn 1.`,
  outOfSeason: ({ names }) => (names.length === 1
    ? `${names[0]} is out of season. Pub Brawl will refuse this deck. Chuck won't.`
    : `${names.length} different cards are out of season. Pub Brawl will refuse this deck. Chuck won't.`),
});

export const SHAPE_COPY = Object.freeze({
  // The one in the picture is the cost curve; the plural is the House's.
  title: 'Curves',
  axis: 'Cost',
  average: 'Average',
  types: { action: ['bear', 'bears'], trap: ['trap', 'traps'], special: ['special', 'specials'] },
  empty: 'No cards in the deck yet.',
});

/** The shape of a deck in one sentence, for whoever cannot see the bars. */
export const shapeWords = (shape) => {
  if (shape.total === 0) return SHAPE_COPY.empty;
  const kinds = Object.entries(SHAPE_COPY.types)
    .map(([type, [one, many]]) => `${shape.types[type]} ${shape.types[type] === 1 ? one : many}`)
    .join(', ');
  const costs = shape.curve
    .filter((col) => col.total > 0)
    .map((col) => `${col.total} at cost ${col.label === '6+' ? '6 or more' : col.label}`)
    .join(', ');
  return `${kinds}. ${costs}. Average cost ${shape.average.toFixed(1)}.`;
};

export const SORT_LABELS = Object.freeze({
  house: 'House order',
  cost: 'Cheapest first',
  attack: 'Hardest hitters',
  health: 'Most health',
  rarity: 'Rarest first',
  name: 'A to Z',
  newest: 'Newest first',
});

export const POOL_COPY = Object.freeze({
  // A search or a filter with nobody in it, which is not the same as having
  // no cards.
  nobody: 'Nobody in here answers to that.',
});

export const CODE_COPY = Object.freeze({
  title: TOOL_LABELS.code,
  kicker: 'Pass it under the table',
  yours: 'Yours',
  yoursHelp: 'The deck in the builder now. Only give it to people who know your type.',
  yoursEmpty: 'No cards, no code. Put someone in the deck first.',
  copy: 'Copy code',
  copied: 'Copied',
  copyFailed: 'This browser would not copy it. Select the code above and copy it by hand.',
  theirs: 'Theirs',
  theirsHelp: 'Paste a code, or the whole message it came in.',
  read: 'Read it',
  owned: (n) => (n === 1 ? 'One card, and you own it.' : `${cards(n)}, and you own them all.`),
  missing: (missing, n) => `You are short ${missing} of the ${n}:`,
  noneOwned: 'You own none of these. Good taste, though.',
  same: 'That is the deck you have out now.',
  load: 'Load this deck',
  loadHave: (n) => `Load the ${n} I own`,
  loadFill: (n) => `Load ${n} and fill the gaps`,
});

// Why a code was turned away, by readDeckCode's reason. Plain, and each says
// what to do about it. The deck in the builder lives only on this screen, so a
// line that sends the player off to reload says what that costs.
export const CODE_REFUSALS = Object.freeze({
  empty: 'Paste a code first.',
  none: 'No deck code in that. One starts with TT1.',
  short: 'That code is cut short. Copy all of it and try again.',
  broken: 'That code has a letter wrong or missing. Copy it again.',
  newer: 'That code is from a newer version of the game. Reload to read it; unsaved changes will be lost.',
  unknown: 'That deck has a card this version does not know. Reload to read it; unsaved changes will be lost.',
  illegal: 'That code is not a legal deck: ten cards at most, two of a kind at most.',
});
