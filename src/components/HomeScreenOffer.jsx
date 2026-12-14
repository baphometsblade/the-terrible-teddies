import { useEffect, useState } from 'react';
import { FOCUS_OUTLINE } from '@/lib/focus';
import {
  installOfferKind, isIosBrowser, playerEngaged, readInstallDismissed, writeInstallDismissed,
} from '@/lib/installOffer';
import { isInstalled, listenForInstall } from '@/lib/pwa';
import { useGameStore } from '@/stores/gameStore';

// The browser's own install bar is held (see listenForInstall) so it does
// not cover the menu. This is the offer, and only for a player who has
// already fought or come back: a first visit, the landing and the door
// never grow it. iOS never fires beforeinstallprompt, so that case is a
// Share-sheet hint instead of a button that does nothing.
const HomeScreenOffer = () => {
  const engaged = useGameStore(playerEngaged);
  const [installed, setInstalled] = useState(() => isInstalled());
  const [offer, setOffer] = useState(null);
  const [dismissed, setDismissed] = useState(() => readInstallDismissed(globalThis.localStorage));

  useEffect(() => listenForInstall(setOffer), []);
  useEffect(() => {
    const onChange = () => setInstalled(isInstalled());
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  const ios = isIosBrowser(globalThis.navigator?.userAgent);
  const kind = installOfferKind({
    installed, dismissed, engaged, hasPrompt: Boolean(offer), ios,
  });
  if (!kind) return null;

  const dismiss = () => {
    writeInstallDismissed(globalThis.localStorage);
    setDismissed(true);
  };

  const accept = async () => {
    const outcome = await offer?.prompt();
    if (outcome === 'accepted') setInstalled(true);
  };

  return (
    <section
      aria-label="Add to Home Screen"
      data-install-offer=""
      data-install-kind={kind}
      className="relative z-10 mx-auto mt-4 w-full max-w-6xl rounded-2xl panel-glass px-4 py-3"
    >
      <h2 className="font-display text-lg font-extrabold leading-tight text-white">On your home screen</h2>
      <p className="mt-0.5 text-sm text-plush-300">
        {kind === 'ios'
          ? 'Tap Share, then Add to Home Screen. The door still asks.'
          : 'It opens here. The door still asks.'}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {kind === 'prompt' && (
          <button
            type="button"
            onClick={accept}
            className={`btn-glass h-11 rounded-xl px-4 font-display text-sm font-bold ${FOCUS_OUTLINE}`}
          >
            Take the bar home
          </button>
        )}
        <button
          type="button"
          onClick={dismiss}
          className={`btn-glass h-11 rounded-xl px-4 font-display text-sm font-bold ${FOCUS_OUTLINE}`}
        >
          Not now
        </button>
      </div>
    </section>
  );
};

export default HomeScreenOffer;
