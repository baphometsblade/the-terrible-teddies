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
//     battle books a loss when the page goes (GameBoard's pagehide), and the
//     Deck Builder may hold a deck not yet saved (it asks before it lets the
//     player leave). Those players get the notice, and its Reload button when
//     they choose to.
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

// html[data-screen] while a screen that holds something a reload would lose is up.
const HOLDS_STATE = ['battle', 'deck'];

/**
 * Reload the page for a chunk that would not load, if that is safe.
 *
 * @param {object} page
 * @param {string | undefined} page.screen document.documentElement.dataset.screen
 * @param {Pick<Storage, 'getItem' | 'setItem'> | null} page.storage sessionStorage
 * @param {number} page.now
 * @param {() => void} page.reload
 * @returns {boolean} whether it reloaded
 */
export function reloadForStaleChunk({ screen, storage, now, reload }) {
  if (HOLDS_STATE.includes(screen)) return false;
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
      screen: win.document.documentElement.dataset.screen,
      storage: sessionStorageOf(win),
      now: Date.now(),
      reload: () => win.location.reload(),
    });
  };
  win.addEventListener('vite:preloadError', answer);
  return () => win.removeEventListener('vite:preloadError', answer);
}
