import { useEffect, useState } from 'react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { isInstalled, listenForInstall } from '@/lib/pwa';

// The browser's own install bar is held (see listenForInstall) so it does
// not cover the menu. This is the offer, and only once that event has fired:
// iOS never fires it, and a menu with nothing to install does not grow.
// It sits under the tiles. Battle stays the one brass button, and stays
// above the fold.
const HomeScreenOffer = () => {
  const [installed, setInstalled] = useState(() => isInstalled());
  const [offer, setOffer] = useState(null);
  const [hidden, setHidden] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => listenForInstall(setOffer), []);
  useEffect(() => {
    const onChange = () => setInstalled(isInstalled());
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  if (installed || hidden || !offer) return null;

  const accept = async () => {
    const outcome = await offer.prompt();
    if (outcome === 'accepted') setInstalled(true);
    else setNote('Left in the browser. The offer stands.');
  };

  return (
    <section
      aria-label="Add to Home Screen"
      data-install-offer=""
      className="relative z-10 mx-auto mt-4 w-full max-w-6xl rounded-2xl panel-glass px-4 py-3"
    >
      <h2 className="font-display text-lg font-extrabold leading-tight text-white">On your home screen</h2>
      <p className="mt-0.5 text-sm text-plush-300">It opens here. The door still asks.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={accept}
          className={`btn-glass h-11 rounded-xl px-4 font-display text-sm font-bold ${FOCUS_OUTLINE}`}
        >
          Take the bar home
        </button>
        <button
          type="button"
          onClick={() => setHidden(true)}
          className={`btn-glass h-11 rounded-xl px-4 font-display text-sm font-bold ${FOCUS_OUTLINE}`}
        >
          Not now
        </button>
      </div>
      {note ? <p role="status" className="mt-2 text-xs text-plush-300">{note}</p> : null}
    </section>
  );
};

export default HomeScreenOffer;
