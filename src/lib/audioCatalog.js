// Every clip the game can play. Paths are same-origin under /sounds/: fetch()
// is covered by connect-src 'self', and a media element would be covered by
// media-src 'self'. Nothing is hotlinked.
//
// `src` lists Ogg/Opus first, then MP3 for Safari. `vary` is how far pitch and
// gain wander so a repeated tap does not sound like a machine.

const clip = (name, volume, extra = {}) => ({
  src: [`/sounds/${name}.ogg`, `/sounds/${name}.mp3`],
  volume,
  vary: extra.vary ?? 0.06,
  bus: extra.bus ?? 'sfx',
  loop: extra.loop === true,
});

export const SOUND_SPECS = Object.freeze({
  tap: clip('tap', 0.28, { vary: 0.08 }),
  tab: clip('tab', 0.26, { vary: 0.05 }),
  sheetOpen: clip('sheet-open', 0.3, { vary: 0.03 }),
  sheetClose: clip('sheet-close', 0.28, { vary: 0.03 }),
  error: clip('error', 0.34, { vary: 0.02 }),

  draw: clip('draw', 0.22),
  hover: clip('hover', 0.16, { vary: 0.1 }),
  select: clip('select', 0.26),
  cardPlay: clip('card-play', 0.32),
  rarityCommon: clip('rarity-common', 0.28, { vary: 0.02 }),
  rarityUncommon: clip('rarity-uncommon', 0.3, { vary: 0.02 }),
  rarityRare: clip('rarity-rare', 0.32, { vary: 0.02 }),
  rarityEpic: clip('rarity-epic', 0.34, { vary: 0.02 }),
  rarityLegendary: clip('rarity-legendary', 0.38, { vary: 0.01 }),

  attack: clip('hit-light', 0.4),
  hitLight: clip('hit-light', 0.38),
  damage: clip('hit-heavy', 0.34),
  hitHeavy: clip('hit-heavy', 0.42),
  block: clip('block', 0.32),
  trap: clip('trap', 0.4),
  special: clip('special', 0.34),
  ko: clip('ko', 0.44, { vary: 0.03 }),
  turnStart: clip('turn-start', 0.26, { vary: 0.02 }),
  heal: clip('heal', 0.3),
  victory: clip('victory', 0.45, { vary: 0.01 }),
  defeat: clip('defeat', 0.4, { vary: 0.01 }),

  coin: clip('coin', 0.3),
  gem: clip('gem', 0.32),
  levelUp: clip('level-up', 0.4, { vary: 0.01 }),
  quest: clip('quest', 0.34, { vary: 0.02 }),

  matchFound: clip('match-found', 0.36, { vary: 0.02 }),
  opponentMove: clip('opponent-move', 0.28),

  pubLoop: clip('pub-loop', 0.55, { vary: 0, bus: 'music', loop: true }),
});

export const SOUND_NAMES = Object.freeze(Object.keys(SOUND_SPECS));

export const raritySound = (rarity) => {
  const key = `rarity${String(rarity || 'common').replace(/^\w/, (c) => c.toUpperCase())}`;
  return SOUND_SPECS[key] ? key : 'rarityCommon';
};

/** Battle names the board already speaks, mapped onto the new clips. */
export const SOUND_ALIASES = Object.freeze({
  cardPlay: 'cardPlay',
  attack: 'hitLight',
  damage: 'hitHeavy',
});
