import { createElement, forwardRef, lazy } from 'react';

// React.lazy for a file that can fail to arrive, which over a phone's
// connection is every file. React.lazy keeps a refused import for the life of
// the page: one dropped request and that screen stayed shut until a reload,
// however often the player tried it again.
//
// Two things stop a file, and they want different answers. A dropped
// connection wants another request. A deploy has taken the file away (the
// site answers its old name with a 404), and only a reload fetches the page
// that knows the new one. So a refusal first asks whether the site answers at
// all. If it does, the file is asked for once more: a request that was only
// dropped is healed there, and the player sees nothing but the spinner. What
// still will not come is marked `reload`. If nobody answers, a reload would
// swap a running game for the browser's offline page, so it is left for the
// player to try again.
//
// The second import() is the first one repeated, with no `?retry=` on its
// address. Chrome and Firefox from 155 send a new request for it. Everything
// before them, Safari 26 included, answers it from memory: the HTML standard
// had pages remember a failed module until whatwg/html#10327, in July 2026.
// There it fails at once and the player is offered the reload, which is right,
// as nothing less can help. A new address gets past that memory for the file
// alone, not for the shared ones it imports (one to twenty-two of them, and
// a dead connection drops them together), and a second copy of App or
// GameShell under another address is a second store and a second session.

/** The longest the site is given to answer before it counts as unreachable. */
export const ANSWER_WAIT_MS = 5000;

const siteAnswers = () => Promise.race([
  fetch('/', { method: 'HEAD', cache: 'no-store' }).then((res) => res.ok, () => false),
  new Promise((resolve) => { setTimeout(resolve, ANSWER_WAIT_MS, false); }),
]);

// Two browsers keep a failure past the page as well, where a reload alone
// would meet it again. Safari 17 to 26 holds on to a preload whose connection
// dropped (webkit.org/b/270357), and Vite preloads every chunk a screen needs.
// And the host sends its 404s with the year-long cache of the files they stand
// in for, so a rolled-back deploy can bring back a name the browser has filed
// as missing. Fetching each one again clears both; the ones that did arrive
// come out of the cache.
const refetchPreloads = () => Promise.all(
  [...document.querySelectorAll('link[rel="modulepreload"]')].map(({ href }) => fetch(href)
    .then((res) => res.ok || fetch(href, { cache: 'reload' }))
    .catch(() => {})),
);

/**
 * React.lazy, except that a failure can be got over. The error it throws
 * carries `reload` (true: only a reload can bring this file) and `renew`,
 * which the boundary that catches it calls so that the next render asks
 * afresh. Not before then: renewed any sooner, React's own second look at
 * the failure would start another request instead of throwing, for ever.
 *
 * @param {() => Promise<{ default: any }>} load
 */
export const lazyRetry = (load) => {
  let Screen;
  const arrive = () => load().catch(async (error) => {
    const reload = await siteAnswers();
    if (reload) {
      await refetchPreloads();
      try { return await load(); } catch { /* the first refusal is the one to report */ }
    }
    throw Object.assign(error, { reload, renew });
  });
  const renew = () => { Screen = lazy(arrive); };
  renew();
  return forwardRef(function LazyRetry(props, ref) {
    return createElement(Screen, { ...props, ref });
  });
};
