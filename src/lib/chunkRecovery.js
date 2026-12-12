// A chunk that will not load is, nearly always, a page older than the deploy:
// the build names every chunk by its content, a deploy replaces the files, and
// a tab or an installed app that was resumed rather than started still asks
// for the old names. Nothing short of a reload recovers it. React.lazy keeps a
// rejected import for the life of the page, and Vite's preload helper never
// asks twice for a stylesheet it has already tried, so "give it another try"
// could never have worked; DialogErrorBoundary now offers the reload by hand.
//
// This is the same reload without being asked. Vite raises `vite:preloadError`
// on window when a dynamic import, or one of its stylesheets, fails (the build
// only: the dev server has no preload helper). Left alone the error goes on to
// the boundary, which shows its notice; here the page is reloaded first, where
// a reload costs the player nothing:
//
//   - Not over a screen that holds something a reload would lose. A live
//     battle books a loss when the page goes (GameBoard's pagehide), the
//     Deck Builder may hold a deck not yet saved (it asks before it lets the
//     player leave), and a Pub Brawl table keeps its match in the page's own
//     state, which nothing picks up again after a reload, so the clock
//     forfeits it. Those players get the notice, and its Reload button when
//     they choose to.
//   - Not while the browser says it is offline. The service worker answers a
//     navigation it cannot make with its offline page, so a reload would trade
//     a loaded game that still plays from the local save for "Could not reach
//     the bar". A stale page after a deploy is online by definition, and the
//     notice's Reload button covers the rest.
//   - At most once a minute, so a failure that outlasts the reload (an offline
//     shell, a CDN that serves old and new files side by side) ends in the
//     notice rather than a loop. The time is kept in sessionStorage, which a
//     reload of the tab keeps; where storage will not hold one, nothing is
//     reloaded, since the guard could not be kept.
//
// Any import counts, not only a dialog's: a background one (analytics, the
// social client) failing for the same reason is the same stale page.

export const CHUNK_RELOAD_KEY = 'tt-chunk-reload';
export const CHUNK_RELOAD_GAP_MS = 60_000;

// The screens that hold something a reload would lose (see screenOf).
const HOLDS_STATE = ['battle', 'deck', 'pub'];

/**
 * Reload the page for a chunk that would not load, if that is safe.
 *
 * @param {object} page
 * @param {string | undefined} page.screen which screen is up (see screenOf)
 * @param {boolean | undefined} page.online navigator.onLine; unknown counts as online
 * @param {Pick<Storage, 'getItem' | 'setItem'> | null} page.storage sessionStorage
 * @param {number} page.now
 * @param {() => void} page.reload
 * @returns {boolean} whether it reloaded
 */
export function reloadForStaleChunk({ screen, online, storage, now, reload }) {
  if (HOLDS_STATE.includes(screen) || online === false) return false;
  try {
    const last = Number(storage.getItem(CHUNK_RELOAD_KEY));
    if (last > 0 && Math.abs(now - last) < CHUNK_RELOAD_GAP_MS) return false;
    storage.setItem(CHUNK_RELOAD_KEY, String(now));
  } catch {
    return false;
  }
  reload();
  return true;
}

// Reading the property is what throws, in a browser that blocks site data.
const sessionStorageOf = (win) => {
  try {
    return win.sessionStorage;
  } catch {
    return null;
  }
};

// The Battle and the Deck Builder mark <html>; Pub Brawl marks its own wrapper
// (ConsentNotice and index.css read html[data-screen], so a third value there
// would move them), which is looked for when <html> names nothing.
const screenOf = (win) => {
  const doc = win.document;
  const marked = doc.documentElement.dataset.screen;
  if (marked) return marked;
  return doc.querySelector?.('[data-screen="pub"]') ? 'pub' : undefined;
};

/**
 * Answer `vite:preloadError` with reloadForStaleChunk. Called once, before the
 * first lazy import is asked for.
 *
 * @param {Window} [win]
 * @returns {() => void} stops listening
 */
export function watchForStaleChunks(win = window) {
  const answer = () => {
    reloadForStaleChunk({
      screen: screenOf(win),
      online: win.navigator?.onLine,
      storage: sessionStorageOf(win),
      now: Date.now(),
      reload: () => win.location.reload(),
    });
  };
  win.addEventListener('vite:preloadError', answer);
  return () => win.removeEventListener('vite:preloadError', answer);
}
