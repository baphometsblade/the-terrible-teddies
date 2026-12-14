// When the in-game install offer may show. The browser's own bar is held
// (see pwa.js) so it does not cover the menu. This decides the replacement:
// nothing on a first visit, a real prompt where the browser has one, and a
// Share-sheet hint on iOS, which never fires beforeinstallprompt.
//
// The offer is mounted only on the menu, which is behind the age door. The
// landing and the door do not import it.

export const INSTALL_DISMISS_KEY = 'terrible-teddies-install-dismissed';

/**
 * A player who has fought, or who has come back on a later day. A first
 * session with no battle is not enough: the prompt waits until the habit
 * is real.
 */
export function playerEngaged(state = {}) {
  const battles = Math.floor(Number(state.totalBattles) || 0);
  const returns = Math.floor(Number(state.consecutiveLogins) || 0);
  return battles >= 1 || returns >= 2;
}

/** iPhone, iPad and iPadOS desktop-mode. The same test as iosNeedsHomeScreen. */
export function isIosBrowser(userAgent) {
  const ua = String(userAgent || '');
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && /Mobile/.test(ua));
}

export function readInstallDismissed(storage) {
  try {
    return storage?.getItem(INSTALL_DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeInstallDismissed(storage) {
  try {
    storage?.setItem(INSTALL_DISMISS_KEY, '1');
  } catch {
    /* A blocked store still hides the offer for this view. */
  }
}

/**
 * 'prompt' when the browser can install, 'ios' for the Share-sheet hint,
 * or null when the offer stays off the screen.
 */
export function installOfferKind({ installed, dismissed, engaged, hasPrompt, ios }) {
  if (installed || dismissed || !engaged) return null;
  if (hasPrompt) return 'prompt';
  if (ios) return 'ios';
  return null;
}
