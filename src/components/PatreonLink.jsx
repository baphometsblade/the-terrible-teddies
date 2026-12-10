import { ExternalLink } from 'lucide-react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { ignoreKeyRepeat } from '@/lib/keyRepeat';
import { PATREON_COPY, patreonHref } from '@/lib/patreon';
import { trackProduct } from '@/lib/productEvents';

// The developer's Patreon (lib/patreon.js) as a real link: it opens in a new
// tab and leaves the game where it was. The closed Buy Gems tab and Settings
// each draw one, and `surface` says which (its campaign tag and its count).
//
// Glass, never brass: brass is a screen's one primary action, and leaving the
// game is never that. rel is noopener without noreferrer, so Patreon still
// sees where the visit came from (the site's Referrer-Policy sends the
// origin and nothing more). Its name says what it is and that it leaves:
// "The developer's Patreon, opens in a new tab", the arrow being the same
// thing said to the eye. The name is an aria-label that starts with the
// words on the link, so a voice command naming them still finds it. Not a
// screen-reader-only span after them: positioned, it counts as a block in a
// flex row, and Chrome read the name with a stray gap before its comma.
//
// The count never stands between the tap and the page. Nothing here prevents
// the default or waits on anything: the count is queued behind the click and
// made a moment later, by a page that is still open (the new tab leaves it
// there), and trackProduct drops its own failures. A middle click opens the
// page too and is counted the same; a held Enter opens it once, not once per
// auto-repeat.
const PatreonLink = ({ surface, className = '' }) => {
  const count = () => {
    setTimeout(() => trackProduct('patreon_open', { surface }), 0);
  };
  return (
    <a
      href={patreonHref(surface)}
      target="_blank"
      rel="noopener"
      aria-label={`${PATREON_COPY.link}, ${PATREON_COPY.newTab}`}
      data-patreon-link={surface}
      onClick={count}
      onAuxClick={(e) => { if (e.button === 1) count(); }}
      onKeyDown={ignoreKeyRepeat}
      className={`btn-glass inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2 text-center font-display text-sm font-bold ${FOCUS_OUTLINE} ${className}`}
    >
      {PATREON_COPY.link}
      <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0" strokeWidth={2.2} />
    </a>
  );
};

export default PatreonLink;
