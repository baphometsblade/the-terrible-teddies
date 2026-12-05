// The door paints before the game store loads. These four preferences still
// have to be right on that first frame (motion, type size, the colour-blind
// palette, the table cloth). They are read from the same persist record the
// store writes, and nothing else: importing the store here would put the card
// catalog back on the age-gate path.

const KEY = 'terrible-teddies-storage';

const DEFAULTS = Object.freeze({
  animationsEnabled: true,
  textSize: 'default',
  colorblindSafe: false,
  board: null,
});

export function readBootPrefs(storage) {
  try {
    // The default is read inside the try. A blocked storage getter throws
    // on the access itself, before getItem, and a default parameter would
    // throw in the caller, where nothing can catch it.
    const box = storage === undefined ? globalThis.localStorage : storage;
    const raw = box?.getItem?.(KEY);
    if (!raw) return { ...DEFAULTS };
    const state = JSON.parse(raw)?.state;
    if (!state || typeof state !== 'object') return { ...DEFAULTS };
    const text = state.textSize === 'large' || state.textSize === 'larger' ? state.textSize : 'default';
    const board = typeof state.equippedBoard === 'string'
      && state.equippedBoard
      && state.equippedBoard !== 'house-board'
      ? state.equippedBoard
      : null;
    return {
      animationsEnabled: state.animationsEnabled !== false,
      textSize: text,
      colorblindSafe: state.colorblindSafe === true,
      board,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Apply the door's preferences onto <html> before React paints. */
export function applyBootPrefs(prefs, root = document.documentElement) {
  root.dataset.motion = prefs.animationsEnabled ? 'on' : 'off';
  root.dataset.text = prefs.textSize === 'large' || prefs.textSize === 'larger' ? prefs.textSize : 'default';
  root.dataset.cb = prefs.colorblindSafe ? 'safe' : 'full';
  if (prefs.board) root.dataset.board = prefs.board;
  else delete root.dataset.board;
}
