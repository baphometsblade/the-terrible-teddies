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

/**
 * The longest each step after a refusal is waited for. A connection that has
 * just dropped one file is the likeliest to stall the next, and the player is
 * behind a spinner with nothing to press.
 */
export const ANSWER_WAIT_MS = 5000;

const inTime = (step, late) => Promise.race([
  step,
  new Promise((resolve) => { setTimeout(resolve, ANSWER_WAIT_MS, late); }),
]);

const siteAnswers = () => inTime(
  fetch('/', { method: 'HEAD', cache: 'no-store' }).then((res) => res.ok, () => false),
  false,
);

// Two browsers keep a failure past the page as well, where a reload alone
// would meet it again. Safari 17 to 26 holds on to a preload whose connection
// dropped (webkit.org/b/270357), and Vite preloads every chunk a screen needs.
// And until api/missing-asset.js answered for them, 404s went out with the
// year-long cache of the files they stood in for, so a browser can still have a
// name on file as missing that a rolled-back deploy brings back. Fetching each
// one again clears both; the ones that did arrive come out of the cache. One
// that is late is let go of as well as given up on: still in flight, it would
// hold up the next request for the same file.
const refetchPreloads = async () => {
  const late = new AbortController();
  const { signal } = late;
  const timer = setTimeout(() => late.abort(), ANSWER_WAIT_MS);
  await Promise.all(
    [...document.querySelectorAll('link[rel="modulepreload"]')].map(({ href }) => fetch(href, { signal })
      .then((res) => res.ok || fetch(href, { cache: 'reload', signal }))
      .catch(() => {})),
  );
  clearTimeout(timer);
};

/**
 * React.lazy, except that a failure can be got over. The error it throws
 * carries `reload` (true: only a reload can bring this file) and `renew`,
 * which the boundary that catches it calls so that the next render asks
 * afresh. Not before then: renewed any sooner, React's own second look at
 * the failure would start another request instead of throwing, for ever.
 *
 * `patient` waits for the second request however long it takes. It is for the
 * files BootScreen covers: that screen says when it is slow and brings its own
 * Reload, and what catches their failure is the crash screen.
 *
 * @param {() => Promise<{ default: any }>} load
 * @param {{ patient?: boolean }} [options]
 */
export const lazyRetry = (load, { patient = false } = {}) => {
  let Screen;
  const arrive = () => load().catch(async (error) => {
    let reload = await siteAnswers();
    if (reload) {
      await refetchPreloads();
      try {
        const screen = await (patient ? load() : inTime(load(), null));
        if (screen) return screen;
        // Slow, not gone: another try takes up the same request.
        reload = false;
      } catch { /* the first refusal is the one to report */ }
    }
    throw Object.assign(error, { reload, renew });
  });
  const renew = () => { Screen = lazy(arrive); };
  renew();
  return forwardRef(function LazyRetry(props, ref) {
    return createElement(Screen, { ...props, ref });
  });
};
