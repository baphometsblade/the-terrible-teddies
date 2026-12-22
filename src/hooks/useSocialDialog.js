import { useCallback, useState } from 'react';

// The dare in this page load's address (?duel=CODE), as the ladder's first
// opening. App strips the address once a session exists and opens the ladder
// with the same code again; the two are one opening.
const arrivalOpening = () => {
  const params = new URLSearchParams(window.location.search);
  return params.has('duel') ? { code: params.get('duel') } : null;
};

/**
 * The ladder (SocialHouse): whether it is open, and what this opening is for.
 *
 * A dare link opens it on Brawls with the challenger, a room link or a friend
 * invite on the room, and the end of a brawl with its receipt. Each is news
 * for one opening. They used to be states of their own that nothing cleared,
 * so every later opening until a reload landed on the old challenger. Now the
 * opening is one value, null while the ladder is shut, so closing it, however
 * it is closed, forgets what it was opened for. The two change in the same
 * render, so the leaving dialog keeps the props it was last drawn with
 * (AnimatePresence) and neither changes tab nor asks for a card on its way out.
 *
 * `openSocial({ code, tab })` while it is already open adds to that opening
 * rather than replacing it: an address can name a dare and the room at once,
 * and the room must not take away the challenger the dare is showing.
 */
export function useSocialDialog() {
  const [opening, setOpening] = useState(arrivalOpening);
  // Apart from the opening, because a brawl's result comes in while the
  // ladder is shut, or in the moment after it reopens.
  const [socialReceipt, setSocialReceipt] = useState(null);

  const openSocial = useCallback((arrival) => setOpening((now) => ({ ...now, ...arrival })), []);
  const closeSocial = useCallback(() => {
    setOpening(null);
    setSocialReceipt(null);
  }, []);

  return {
    showSocial: opening !== null,
    duelCode: opening?.code || '',
    socialTab: opening?.tab || '',
    socialReceipt,
    openSocial,
    closeSocial,
    setSocialReceipt,
  };
}
