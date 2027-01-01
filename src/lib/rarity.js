// Single source of truth for rarity styling across the app. Every surface
// that colors by rarity (TeddyCard frames, pack-opening reveals, deck builder,
// collection, battle pass) reads from this map so the tiers can never drift.
//
// Palette: "toy chest after dark" — dark tinted card faces with saturated
// accents that read against night/plush surfaces. Legendary is brass, the
// game's signature accent, not generic gold.

export const RARITY_ORDER = ['common', 'uncommon', 'rare', 'epic', 'legendary'];

// Metal for each tier's card frame, drawn as a gradient border (see TeddyCard):
// pewter, verdigris, steel-blue, amethyst, brass. A flat border colour reads as
// a coloured outline; a light-to-dark-to-light gradient reads as a polished
// edge catching the light, which is most of what makes a card look printed
// rather than drawn.
export const RARITY_METAL = {
  common: 'linear-gradient(145deg, #e7e5e4 0%, #78716c 35%, #d6d3d1 60%, #57534e 100%)',
  uncommon: 'linear-gradient(145deg, #a7f3d0 0%, #047857 35%, #6ee7b7 60%, #064e3b 100%)',
  rare: 'linear-gradient(145deg, #bae6fd 0%, #0369a1 35%, #7dd3fc 60%, #0c4a6e 100%)',
  epic: 'linear-gradient(145deg, #f5d0fe 0%, #7e22ce 35%, #e879f9 60%, #4c1d95 100%)',
  legendary: 'linear-gradient(145deg, #fef3c7 0%, #b45309 30%, #fde68a 55%, #78350f 80%, #fbbf24 100%)',
};

// Signed-in cards catch a brighter lip and a deeper seat. The share canvas
// keeps RARITY_METAL: its gradient parser expects the four-stop form.
export const HOUSE_RARITY_METAL = {
  common: 'linear-gradient(160deg, #f5f5f4 0%, #a8a29e 22%, #57534e 48%, #d6d3d1 72%, #44403c 100%)',
  uncommon: 'linear-gradient(160deg, #d1fae5 0%, #34d399 22%, #047857 48%, #6ee7b7 72%, #064e3b 100%)',
  rare: 'linear-gradient(160deg, #e0f2fe 0%, #38bdf8 22%, #0369a1 48%, #7dd3fc 72%, #0c4a6e 100%)',
  epic: 'linear-gradient(160deg, #fae8ff 0%, #e879f9 22%, #7e22ce 48%, #f0abfc 72%, #4c1d95 100%)',
  legendary: 'linear-gradient(160deg, #fff7d6 0%, #fde68a 18%, #b45309 42%, #fef3c7 64%, #78350f 82%, #fbbf24 100%)',
};

export const RARITY = {
  common: {
    // dark card-face gradient (TeddyCard frame)
    bg: 'from-plush-800 to-night-800',
    // saturated gradient for chips, filter pills, and glows on dark panels
    gradient: 'from-stone-400 to-stone-600',
    border: 'border-stone-400',
    borderHex: '#a8a29e',
    glow: 'shadow-stone-400/40',
    // light tint readable on dark surfaces
    text: 'text-stone-300',
    hex: ['#a8a29e', '#d6d3d1'],
  },
  uncommon: {
    bg: 'from-emerald-900 to-night-800',
    gradient: 'from-emerald-400 to-emerald-600',
    border: 'border-emerald-500',
    borderHex: '#10b981',
    glow: 'shadow-emerald-400/50',
    text: 'text-emerald-300',
    hex: ['#34d399', '#10b981', '#6ee7b7'],
  },
  rare: {
    bg: 'from-sky-900 to-night-800',
    gradient: 'from-sky-400 to-sky-600',
    border: 'border-sky-500',
    borderHex: '#0ea5e9',
    glow: 'shadow-sky-400/50',
    text: 'text-sky-300',
    hex: ['#38bdf8', '#7dd3fc', '#0ea5e9'],
  },
  epic: {
    bg: 'from-purple-900 to-night-800',
    gradient: 'from-purple-400 to-purple-600',
    border: 'border-purple-500',
    borderHex: '#a855f7',
    glow: 'shadow-purple-400/50',
    text: 'text-purple-300',
    hex: ['#9333ea', '#a855f7', '#c084fc'],
  },
  legendary: {
    bg: 'from-amber-900 via-night-800 to-amber-950',
    gradient: 'from-brass-300 to-brass-500',
    border: 'border-brass-400',
    borderHex: '#f59e0b',
    glow: 'shadow-brass-300/80',
    text: 'text-brass-300',
    hex: ['#fbbf24', '#f59e0b', '#d97706'],
  },
};
